import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  CLAIM_FAILURES, claimFailure, normalizeClaimSuccess, normalizeClaimToken,
  type ClaimErrorCode, type ClaimResponse,
} from "@/lib/ticket-claim-contract";

const RPC_ERRORS: Record<string, ClaimErrorCode> = {
  NOD01: "INVALID_OR_USED",
  NOD02: "ALREADY_CLAIMED", // RPC does not identify the existing claimant.
  NOD03: "EXPIRED",
  NOD04: "PROFILE_NOT_FOUND",
  NOD05: "ACCOUNT_LINK_CONFLICT",
  NOD06: "CLAIM_NOT_AVAILABLE",
  NOD07: "CLAIM_CONFLICT",
  "23505": "PARTICIPANT_LINK_CONFLICT",
  PGRST202: "TEMPORARY_FAILURE",
  "42883": "TEMPORARY_FAILURE",
  "42501": "TEMPORARY_FAILURE",
};

function reply(body: ClaimResponse) {
  return NextResponse.json(body, {
    status: body.success ? 200 : CLAIM_FAILURES[body.code].status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ") || !authorization.slice(7).trim()) {
      return reply(claimFailure("AUTH_REQUIRED"));
    }
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(authorization.slice(7));
    if (userError || !user) return reply(claimFailure("AUTH_REQUIRED"));

    let body: unknown;
    try { body = await request.json(); }
    catch { return reply(claimFailure("INVALID_REQUEST")); }
    const token = body && typeof body === "object" && "token" in body
      ? normalizeClaimToken(body.token)
      : null;
    if (!token) return reply(claimFailure("INVALID_REQUEST"));

    // One authorized transaction only. Actor is verified; participant is derived
    // from the token in SQL. No direct writes or UUID-only linking fallback.
    const { data, error } = await supabaseAdmin.rpc("claim_ticket_for_user", {
      p_user_id: user.id,
      p_token_hash: createHash("sha256").update(token).digest("hex"),
    });
    if (error) {
      const code = Object.hasOwn(RPC_ERRORS, error.code) ? RPC_ERRORS[error.code] : "TEMPORARY_FAILURE";
      return reply(claimFailure(code));
    }
    const result = normalizeClaimSuccess(data);
    if (!result) {
      console.error("Ticket claim returned an invalid response.");
      return reply(claimFailure("TEMPORARY_FAILURE"));
    }
    return reply(result);
  } catch {
    // Never log request URLs, credentials, claim tokens or database diagnostics.
    console.error("Ticket claim could not be confirmed.");
    return reply(claimFailure("TEMPORARY_FAILURE"));
  }
}
