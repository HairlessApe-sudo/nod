import "server-only";
import { createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isUuid } from "@/lib/checkout-selection";

const TTL = 86400;
const PURPOSE = "nod:checkout-context:v1";
function key(purpose: string): Buffer {
  const encoded = process.env.TICKET_CLAIM_ENCRYPTION_KEY;
  if (typeof encoded !== "string") throw new Error("Checkout context unavailable");
  const root = Buffer.from(encoded, "base64");
  if (root.length !== 32 || root.toString("base64") !== encoded) throw new Error("Checkout context unavailable");
  return Buffer.from(hkdfSync("sha256", root, "nod:checkout-context:hkdf:v1", purpose, 32));
}
function now(): number {
  const value = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(value + TTL)) throw new Error("Checkout context unavailable");
  return value;
}
function mac(id: string, payload: string): Buffer {
  return createHmac("sha256", key(PURPOSE)).update(`${PURPOSE}\n${id}\n${payload}`).digest();
}
export function checkoutContextCookieName(id: string): string {
  if (!isUuid(id)) throw new Error("Invalid checkout context");
  return `${process.env.NODE_ENV === "development" ? "nod-dev-context-" : "__Host-nod-context-"}${id}`;
}
export function createCheckoutContext() {
  const contextId = randomUUID();
  const issued = now();
  const payload = `v1.${issued}.${issued + TTL}.${randomBytes(32).toString("base64url")}`;
  return { contextId, name: checkoutContextCookieName(contextId), value: `${payload}.${mac(contextId, payload).toString("base64url")}`,
    options: { httpOnly: true as const, secure: process.env.NODE_ENV !== "development", sameSite: "lax" as const, path: "/" as const, maxAge: TTL } };
}
export function verifyCheckoutContext(id: unknown, value: unknown): string | null {
  try {
    if (!isUuid(id) || typeof value !== "string" || value.length > 256
      || !/^v1\.(0|[1-9][0-9]{0,15})\.(0|[1-9][0-9]{0,15})\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
    const [version, issued, expires, nonce, signature] = value.split(".");
    const current = now();
    if (!Number.isSafeInteger(Number(issued)) || !Number.isSafeInteger(Number(expires)) || Number(expires) - Number(issued) !== TTL
      || Number(issued) > current || Number(expires) <= current) return null;
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.toString("base64url") !== signature || Buffer.from(nonce, "base64url").toString("base64url") !== nonce) return null;
    const expected = mac(id, [version, issued, expires, nonce].join("."));
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    return createHmac("sha256", key("nod:checkout-scope:v1")).update(`${id}\n${value}`).digest("hex");
  } catch { return null; }
}
export function checkoutRequestHashes(scope: string, idempotencyKey: string, request: Record<string, unknown>) {
  if (!/^[a-f0-9]{64}$/.test(scope) || !isUuid(idempotencyKey)) throw new Error("Invalid checkout request");
  const signing = key("nod:checkout-idempotency:v1");
  return {
    scopeHash: scope,
    keyHash: createHmac("sha256", signing).update(`key\n${scope}\n${idempotencyKey}`).digest("hex"),
    payloadHash: createHmac("sha256", signing).update(`payload\n${scope}\n${JSON.stringify(request)}`).digest("hex"),
  };
}
