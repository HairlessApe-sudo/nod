import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { CHECKOUT_RESPONSE_HEADERS, readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
import { isTicketToken, parseParticipantFields } from "@/lib/ops-contract";
import { statusForRpcError, STATUS_MESSAGES } from "@/lib/ops-auth";

export const runtime = "nodejs";
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CHECKOUT_RESPONSE_HEADERS });
const fail = (status: number) => reply({ error: status === 404 ? "This ticket link is invalid or has expired. Ask the organisers for a new one." : STATUS_MESSAGES[status] ?? STATUS_MESSAGES[503] }, status);

// Guest ticket access without an account. The capability token travels only in a POST body
// (never in a URL, log line or referrer); the database receives only its SHA-256 hash.
export async function POST(request: NextRequest) {
  try {
    if (!sameOriginCheckoutRequest(request)) return fail(403);
    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); } catch { return fail(400); }
    if (!isTicketToken(body.token) || Object.keys(body).some(k => k !== "token" && k !== "fields")) return fail(400);
    const hash = createHash("sha256").update(body.token).digest("hex");
    if (body.fields === undefined) {
      const r = await supabaseAdmin.rpc("nod_guest_ticket", { p_token_hash: hash });
      if (r.error) return fail(statusForRpcError(r.error.code));
      return r.data?.success === true ? reply({ success: true, ticket: r.data.ticket }) : fail(503);
    }
    const fields = parseParticipantFields(body.fields);
    if (!fields) return fail(400);
    const r = await supabaseAdmin.rpc("nod_guest_ticket_update", { p_token_hash: hash, p_fields: fields });
    if (r.error) return fail(statusForRpcError(r.error.code));
    return reply({ success: true });
  } catch { return fail(503); }
}
