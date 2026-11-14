import "server-only";
import { hkdfSync, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isUuid } from "@/lib/checkout-selection";

const TTL = 24 * 60 * 60;
const PURPOSE = "nod:checkout-receipt:v1";

function signingKey() {
  const encoded = process.env.TICKET_CLAIM_ENCRYPTION_KEY;
  if (typeof encoded !== "string") throw new Error("Checkout access unavailable");
  const rootKey = Buffer.from(encoded, "base64");
  if (rootKey.length !== 32 || rootKey.toString("base64") !== encoded) throw new Error("Checkout access unavailable");
  return Buffer.from(hkdfSync("sha256", rootKey,
    "nod:checkout-access:hkdf:v1", PURPOSE, 32));
}

export function assertCheckoutAccessConfigured(): void {
  signingKey();
}

export function checkoutCookieName(orderId: string): string {
  if (!isUuid(orderId)) throw new Error("Invalid checkout reference");
  return `${process.env.NODE_ENV === "development" ? "nod-dev-order-" : "__Host-nod-order-"}${orderId}`;
}

function signature(orderId: string, payload: string): Buffer {
  return createHmac("sha256", signingKey()).update(`${PURPOSE}\n${orderId}\n${payload}`).digest();
}

function nowSeconds(): number {
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + TTL)) {
    throw new Error("Checkout access clock unavailable");
  }
  return now;
}

export function createCheckoutAccess(orderId: string) {
  if (!isUuid(orderId)) throw new Error("Invalid checkout reference");
  const iat = nowSeconds();
  const payload = `v1.${iat}.${iat + TTL}.${randomBytes(32).toString("base64url")}`;
  return {
    name: checkoutCookieName(orderId),
    value: `${payload}.${signature(orderId, payload).toString("base64url")}`,
    options: {
      httpOnly: true as const,
      secure: process.env.NODE_ENV !== "development",
      sameSite: "lax" as const,
      path: "/" as const,
      maxAge: TTL,
    },
  };
}

export function verifyCheckoutAccess(orderId: unknown, value: unknown): boolean {
  try {
    if (!isUuid(orderId) || typeof value !== "string" || value.length > 256) return false;
    if (!/^v1\.(0|[1-9][0-9]{0,15})\.(0|[1-9][0-9]{0,15})\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(value)) return false;
    const parts = value.split(".");
    const iat = Number(parts[1]);
    const exp = Number(parts[2]);
    const now = nowSeconds();
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || iat < 0 || exp - iat !== TTL || iat > now || exp <= now) return false;
    const supplied = Buffer.from(parts.pop() ?? "", "base64url");
    if (supplied.toString("base64url") !== value.split(".")[4]) return false;
    const nonce = parts[3];
    if (Buffer.from(nonce, "base64url").toString("base64url") !== nonce) return false;
    const expected = signature(orderId, parts.join("."));
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  } catch {
    return false;
  }
}
