import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { CHECKOUT_RESPONSE_HEADERS, readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
import { parseWaitlistJoin } from "@/lib/ops-contract";

export const runtime = "nodejs";
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CHECKOUT_RESPONSE_HEADERS });

// Public waitlist registration for sold-out events. The response never reveals whether the
// address was already registered. No email is sent: follow-up is manual (see handover report).
export async function POST(request: NextRequest) {
  try {
    if (process.env.NODE_ENV === "production") return reply({ error: "The waitlist is not open yet." }, 503);
    if (!sameOriginCheckoutRequest(request)) return reply({ error: "Request denied." }, 403);
    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); } catch { return reply({ error: "Check your details and try again." }, 400); }
    const input = parseWaitlistJoin(body);
    if (!input) return reply({ error: "Check your name and email address." }, 400);
    const result = await supabaseAdmin.rpc("nod_waitlist_join", { p_event_id: input.eventId, p_ticket_type_id: input.ticketTypeId, p_email: input.email, p_name: input.name });
    if (result.error) return reply({ error: result.error.code === "NOD83" ? "This event is not open for a waitlist." : result.error.code === "NOD81" ? "Check your name and email address." : "The waitlist is temporarily unavailable." }, result.error.code === "NOD83" ? 404 : result.error.code === "NOD81" ? 400 : 503);
    const outcome = result.data?.result;
    if (outcome !== "registered" && outcome !== "tickets_available") return reply({ error: "The waitlist is temporarily unavailable." }, 503);
    return reply({ success: true, result: outcome });
  } catch { return reply({ error: "The waitlist is temporarily unavailable." }, 503); }
}
