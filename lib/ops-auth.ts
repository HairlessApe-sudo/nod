import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { CAPABILITIES, isUuid, type Capability } from "@/lib/ops-contract";

export const OPS_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", Vary: "Cookie, Authorization" };
type Denied = { ok: false; state: "sign_in" | "forbidden" | "unavailable" };
export type UserAccess = { ok: true; userId: string; token: string; expiresAt: number } | Denied;
export type StaffAccess = { ok: true; actorId: string; token: string; expiresAt: number; capabilities: Capability[] } | Denied;

export function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  return header?.startsWith("Bearer ") ? header.slice(7) : null;
}

// Identity comes from Supabase Auth (getUser), never from decoded claims; expiry is only a fast reject.
export async function verifyUserToken(value: unknown): Promise<UserAccess> {
  if (typeof value !== "string" || value.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return { ok: false, state: "sign_in" };
  let expiresAt: number;
  try {
    expiresAt = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8")).exp;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return { ok: false, state: "sign_in" };
  } catch { return { ok: false, state: "sign_in" }; }
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(value);
    if (error || !data?.user || !isUuid(data.user.id)) return { ok: false, state: "sign_in" };
    return { ok: true, userId: data.user.id, token: value, expiresAt };
  } catch { return { ok: false, state: "unavailable" }; }
}

// Staff = any active profile with at least one capability. Each RPC re-checks the specific capability.
export async function verifyStaffToken(value: unknown): Promise<StaffAccess> {
  const user = await verifyUserToken(value);
  if (!user.ok) return user;
  try {
    const result = await supabaseAdmin.rpc("nod_ops_capabilities", { p_actor_id: user.userId });
    if (result.error) return { ok: false, state: result.error.code === "NOD80" ? "forbidden" : "unavailable" };
    const caps = result.data?.capabilities;
    if (result.data?.contract !== "nod-event-ops-v1" || !Array.isArray(caps)) return { ok: false, state: "unavailable" };
    const capabilities = caps.filter((c: unknown): c is Capability => (CAPABILITIES as readonly unknown[]).includes(c));
    if (!capabilities.length) return { ok: false, state: "forbidden" };
    return { ok: true, actorId: user.userId, token: user.token, expiresAt: user.expiresAt, capabilities };
  } catch { return { ok: false, state: "unavailable" }; }
}

// Map database error codes to HTTP without exposing database or provider messages.
export function statusForRpcError(code: string | undefined): number {
  return code === "NOD80" ? 403 : code === "NOD81" ? 400 : code === "NOD82" ? 409 : code === "NOD83" ? 404 : 503;
}
export const STATUS_MESSAGES: Record<number, string> = {
  400: "Check the submitted fields and try again.",
  401: "Sign in again to continue.",
  403: "Your account is not authorised for this action.",
  404: "This record was not found.",
  409: "This changed in the meantime or conflicts with existing data. Reload and review before retrying.",
  503: "This function is temporarily unavailable. No change was confirmed.",
};
