import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const ENCRYPTION_KEY_VERSION = 1;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export type ClaimEmailPayload = {
  orderId: string;
  orderNumber: number;
  recipientEmail: string;
  tickets: Array<{
    orderHolderId: string;
    token: string;
    expiresAt: string;
  }>;
};

function hashClaimToken(token: string) {
  return createHash("sha256")
    .update(token)
    .digest("hex");
}

function generateClaimToken() {
  return randomBytes(32).toString("base64url");
}

function getEncryptionKey(): Buffer {
  const encodedKey =
    process.env.TICKET_CLAIM_ENCRYPTION_KEY;

  if (!encodedKey) {
    throw new Error(
      "Missing TICKET_CLAIM_ENCRYPTION_KEY environment variable."
    );
  }

  const key = Buffer.from(encodedKey, "base64");

  if (
    key.length !== 32 ||
    key.toString("base64") !== encodedKey
  ) {
    throw new Error(
      "TICKET_CLAIM_ENCRYPTION_KEY must be a valid base64-encoded 32-byte key."
    );
  }

  return key;
}

export function generateTicketClaimData(
  expiresInDays = 30
) {
  if (
    !Number.isFinite(expiresInDays) ||
    expiresInDays <= 0
  ) {
    throw new Error(
      "Claim-token expiry must be a positive number of days."
    );
  }

  const token = generateClaimToken();
  const tokenHash = hashClaimToken(token);
  const createdAt = new Date();
  const expiresAt = new Date(
    createdAt.getTime() +
      expiresInDays * 24 * 60 * 60 * 1000
  );

  return {
    token,
    tokenHash,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export function encryptClaimEmailPayload(
  payload: ClaimEmailPayload
): {
  encryptedPayload: string;
  keyVersion: number;
} {
  validateClaimEmailPayload(payload);

  const key = getEncryptionKey();
  const iv = randomBytes(IV_LENGTH);

  const cipher = createCipheriv(
    ENCRYPTION_ALGORITHM,
    key,
    iv
  );

  const plaintext = Buffer.from(
    JSON.stringify(payload),
    "utf8"
  );

  const ciphertext = Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return {
    encryptedPayload: [
      iv.toString("base64url"),
      authTag.toString("base64url"),
      ciphertext.toString("base64url"),
    ].join("."),
    keyVersion: ENCRYPTION_KEY_VERSION,
  };
}

export function decryptClaimEmailPayload(
  encryptedPayload: string,
  keyVersion: number
): ClaimEmailPayload {
  if (keyVersion !== ENCRYPTION_KEY_VERSION) {
    throw new Error(
      `Unsupported claim encryption key version: ${keyVersion}`
    );
  }

  const parts = encryptedPayload.split(".");

  if (parts.length !== 3) {
    throw new Error("Invalid encrypted claim payload.");
  }

  const [ivEncoded, authTagEncoded, ciphertextEncoded] =
    parts;

  const iv = Buffer.from(ivEncoded, "base64url");
  const authTag = Buffer.from(
    authTagEncoded,
    "base64url"
  );
  const ciphertext = Buffer.from(
    ciphertextEncoded,
    "base64url"
  );

  if (
    iv.length !== IV_LENGTH ||
    authTag.length !== AUTH_TAG_LENGTH ||
    ciphertext.length === 0
  ) {
    throw new Error("Invalid encrypted claim payload.");
  }

  const decipher = createDecipheriv(
    ENCRYPTION_ALGORITHM,
    getEncryptionKey(),
    iv
  );

  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  const parsed: unknown = JSON.parse(
    plaintext.toString("utf8")
  );

  validateClaimEmailPayload(parsed);

  return parsed;
}

function validateClaimEmailPayload(
  value: unknown
): asserts value is ClaimEmailPayload {
  if (
    !value ||
    typeof value !== "object" ||
    !("orderId" in value) ||
    !("orderNumber" in value) ||
    !("recipientEmail" in value) ||
    !("tickets" in value) ||
    typeof value.orderId !== "string" ||
    !value.orderId.trim() ||
    typeof value.orderNumber !== "number" ||
    !Number.isSafeInteger(value.orderNumber) ||
    typeof value.recipientEmail !== "string" ||
    !value.recipientEmail.trim() ||
    !Array.isArray(value.tickets) ||
    value.tickets.length === 0
  ) {
    throw new Error("Invalid claim email payload.");
  }

  for (const ticket of value.tickets) {
    if (
      !ticket ||
      typeof ticket !== "object" ||
      !("orderHolderId" in ticket) ||
      !("token" in ticket) ||
      !("expiresAt" in ticket) ||
      typeof ticket.orderHolderId !== "string" ||
      !ticket.orderHolderId.trim() ||
      typeof ticket.token !== "string" ||
      !ticket.token.trim() ||
      typeof ticket.expiresAt !== "string" ||
      !Number.isFinite(Date.parse(ticket.expiresAt))
    ) {
      throw new Error(
        "Invalid ticket claim data in email payload."
      );
    }
  }

  const holderIds = value.tickets.map(
    (ticket) => ticket.orderHolderId
  );

  if (new Set(holderIds).size !== holderIds.length) {
    throw new Error(
      "Duplicate order holder in claim email payload."
    );
  }
}

export async function createTicketClaimToken(
  ticketId: string,
  expiresInDays = 30
) {
  const claim = generateTicketClaimData(expiresInDays);

  const { error } = await supabaseAdmin
    .from("tickets")
    .update({
      claim_token_hash: claim.tokenHash,
      claim_token_created_at: claim.createdAt,
      claim_token_expires_at: claim.expiresAt,
      claimed_at: null,
      claimed_by: null,
    })
    .eq("id", ticketId);

  if (error) {
    throw new Error(
      `Failed to create ticket claim token: ${error.message}`
    );
  }

  return {
    token: claim.token,
    expiresAt: new Date(claim.expiresAt),
  };
}