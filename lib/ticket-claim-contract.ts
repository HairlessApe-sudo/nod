// Public browser/server contract. No Supabase clients, secrets or token hashes.
export type ClaimedTicket = {
  ticket_number: number;
  event: { name: string; starts_at: string; ends_at: string | null };
  player: { first_name: string; last_name: string };
};
export type ClaimSuccess = { success: true; ticket: ClaimedTicket };

export const CLAIM_FAILURES = {
  AUTH_REQUIRED: { status: 401, error: "Sign in to claim your ticket." },
  INVALID_REQUEST: { status: 400, error: "A valid ticket claim link is required." },
  INVALID_OR_USED: { status: 404, error: "This claim link is invalid or has already been used. Check your account for existing tickets." },
  EXPIRED: { status: 410, error: "This ticket claim link has expired." },
  ALREADY_CLAIMED: { status: 409, error: "This ticket has already been claimed. Check your account or contact the organiser." },
  ACCOUNT_LINK_CONFLICT: { status: 409, error: "Your account is linked to a different participant. Contact the organiser for help." },
  PARTICIPANT_LINK_CONFLICT: { status: 409, error: "This participant is linked to another account. Contact the organiser for help." },
  PROFILE_NOT_FOUND: { status: 404, error: "Your NOD profile could not be found. Contact the organiser for help." },
  CLAIM_NOT_AVAILABLE: { status: 409, error: "This ticket cannot be claimed. Contact the organiser for help." },
  CLAIM_CONFLICT: { status: 409, error: "The claim could not be completed. Check your account before trying again." },
  TEMPORARY_FAILURE: { status: 503, error: "We could not confirm your claim. Check your account before trying again." },
} as const;
export type ClaimErrorCode = keyof typeof CLAIM_FAILURES;
export type ClaimFailure = { success: false; code: ClaimErrorCode; error: string };
export type ClaimResponse = ClaimSuccess | ClaimFailure;

export function claimFailure(code: ClaimErrorCode): ClaimFailure {
  return { success: false, code, error: CLAIM_FAILURES[code].error };
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}

// Validate and project, never pass through privileged RPC JSON to the browser.
export function normalizeClaimSuccess(value: unknown): ClaimSuccess | null {
  if (!record(value) || value.success !== true || !record(value.ticket)) return null;
  const ticket = value.ticket;
  if (typeof ticket.ticket_number !== "number" || !Number.isSafeInteger(ticket.ticket_number) || ticket.ticket_number < 1) return null;
  if (!record(ticket.event) || !record(ticket.player)) return null;
  const { event, player } = ticket;
  if (typeof event.name !== "string" || !event.name.trim() || !timestamp(event.starts_at) || !(event.ends_at === null || timestamp(event.ends_at))) return null;
  if (typeof player.first_name !== "string" || typeof player.last_name !== "string") return null;
  return {
    success: true,
    ticket: {
      ticket_number: ticket.ticket_number,
      event: { name: event.name, starts_at: event.starts_at, ends_at: event.ends_at },
      player: { first_name: player.first_name, last_name: player.last_name },
    },
  };
}

export function parseClaimResponse(value: unknown): ClaimResponse | null {
  const success = normalizeClaimSuccess(value);
  if (success) return success;
  if (!record(value) || value.success !== false || typeof value.code !== "string" || !Object.hasOwn(CLAIM_FAILURES, value.code) || typeof value.error !== "string") return null;
  // Ignore untrusted error text; display only the canonical allowlisted message.
  return claimFailure(value.code as ClaimErrorCode);
}

export function normalizeClaimToken(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  const token = value.trim();
  return /^[A-Za-z0-9_-]+$/.test(token) ? token : null;
}
export function parseClaimTokenQuery(query: URLSearchParams): string | null {
  const tokens = query.getAll("token");
  return tokens.length === 1 ? normalizeClaimToken(tokens[0]) : null;
}
