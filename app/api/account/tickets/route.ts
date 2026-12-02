import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { OPS_HEADERS, STATUS_MESSAGES, bearer, statusForRpcError, verifyUserToken } from "@/lib/ops-auth";
import { readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
import { isUuid, parseParticipantFields } from "@/lib/ops-contract";

export const runtime = "nodejs";
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: OPS_HEADERS });
const fail = (status: number) => reply({ error: STATUS_MESSAGES[status] ?? STATUS_MESSAGES[503] }, status);

// A participant's own tickets. Ownership is decided in SQL from the verified user id only.
export async function GET(request: NextRequest) {
  try {
    const user = await verifyUserToken(bearer(request));
    if (!user.ok) return fail(user.state === "sign_in" ? 401 : 503);
    const result = await supabaseAdmin.rpc("nod_participant_tickets", { p_user_id: user.userId });
    if (result.error) return fail(result.error.code === "NOD80" ? 403 : 503);
    return result.data?.success === true ? reply(result.data) : fail(503);
  } catch { return fail(503); }
}

export async function PATCH(request: NextRequest) {
  try {
    if (process.env.NODE_ENV === "production") return fail(503);
    if (!sameOriginCheckoutRequest(request)) return fail(403);
    const user = await verifyUserToken(bearer(request));
    if (!user.ok) return fail(user.state === "sign_in" ? 401 : 503);
    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); } catch { return fail(400); }
    const fields = parseParticipantFields(body.fields);
    if (!isUuid(body.ticketId) || !fields || Object.keys(body).some(k => k !== "ticketId" && k !== "fields")) return fail(400);
    const result = await supabaseAdmin.rpc("nod_participant_update", { p_user_id: user.userId, p_ticket_id: body.ticketId, p_fields: fields });
    if (result.error) return fail(statusForRpcError(result.error.code));
    return reply({ success: true });
  } catch { return fail(503); }
}
