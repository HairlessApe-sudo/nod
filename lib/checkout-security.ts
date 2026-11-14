import "server-only";

export const CHECKOUT_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function sameOriginCheckoutRequest(request: Request): boolean {
  try {
    return request.headers.get("origin") === new URL(request.url).origin
      && !["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "");
  } catch { return false; }
}

function localSiteOrigin(): string | null {
  try {
    const site = new URL(process.env.NOD_SITE_URL ?? "");
    return ["http:", "https:"].includes(site.protocol)
      && ["127.0.0.1", "localhost", "[::1]"].includes(site.hostname)
      && !site.username && !site.password && !site.search && !site.hash && site.pathname === "/"
      ? site.origin : null;
  } catch { return null; }
}

export function developmentPaymentsEnabled(): boolean {
  return process.env.NODE_ENV === "development"
    && process.env.PAYMENT_PROVIDER === "development"
    && process.env.ENABLE_DEVELOPMENT_PAYMENTS === "true"
    && !process.env.VERCEL && !process.env.VERCEL_ENV
    && localSiteOrigin() !== null;
}

export function developmentPaymentRequestAllowed(request: Request): boolean {
  return developmentPaymentsEnabled() && sameOriginCheckoutRequest(request)
    && new URL(request.url).origin === localSiteOrigin();
}

// Enforce the body bound while streaming, not after an unbounded request.json().
export async function readCheckoutBody(request: Request): Promise<Record<string, unknown>> {
  const limit = 128 * 1024;
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) throw new Error("Invalid checkout input");
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw new Error("Invalid checkout input");
  if (!request.body) throw new Error("Invalid checkout input");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error("Invalid checkout input"); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid checkout input");
  return parsed as Record<string, unknown>;
}
