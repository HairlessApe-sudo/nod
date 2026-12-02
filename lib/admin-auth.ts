import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isUuid } from "@/lib/checkout-selection";

export const ADMIN_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", Vary: "Cookie, Authorization" };
export type AdminAccess = { ok: true; actorId: string; token: string; expiresAt: number } | { ok: false; state: "sign_in" | "forbidden" | "unavailable" };
export const adminCookieName = () => process.env.NODE_ENV === "production" ? "__Host-nod_admin_session" : "nod_admin_session";
export function adminCookieOptions(expiresAt: number, nowMs = Date.now()) {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const, path: "/", maxAge: Math.max(0, Math.min(900, expiresAt - Math.floor(nowMs / 1000))) };
}

export async function verifyAdminToken(value: unknown): Promise<AdminAccess> {
  if (typeof value !== "string" || value.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return { ok: false, state: "sign_in" };
  let expiresAt: number;
  try {
    // Expiry is only a rejection/TTL bound. Authority comes from Auth.getUser,
    // then the protected SQL role contract, never from decoded role/email claims.
    const payload = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"));
    expiresAt = payload.exp;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return { ok: false, state: "sign_in" };
  } catch { return { ok: false, state: "sign_in" }; }
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(value);
    if (error || !data?.user || !isUuid(data.user.id)) return { ok: false, state: "sign_in" };
    const role = await supabaseAdmin.rpc("nod_admin_access", { p_actor_id: data.user.id });
    if (role.error) return { ok: false, state: role.error.code === "NOD80" ? "forbidden" : "unavailable" };
    if (role.data?.contract !== "nod-event-admin-v1" || typeof role.data.authorized !== "boolean") return { ok: false, state: "unavailable" };
    if (!role.data.authorized) return { ok: false, state: "forbidden" };
    return { ok: true, actorId: data.user.id, token: value, expiresAt };
  } catch { return { ok: false, state: "unavailable" }; }
}
