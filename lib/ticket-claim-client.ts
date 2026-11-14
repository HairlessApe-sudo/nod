import {
  claimFailure, normalizeClaimToken, parseClaimResponse,
  type ClaimedTicket, type ClaimFailure,
} from "@/lib/ticket-claim-contract";

export type ClaimSession = { access_token: string; user: { id: string } };
export type ClaimClientOutcome =
  | { status: "success"; receipt: "claimed" | "already_claimed_self"; ticket: ClaimedTicket }
  | { status: "error"; failure: ClaimFailure; authContextChanged?: true };
export type ClaimPageState = ClaimClientOutcome | { status: "loading" | "ready" | "claiming" | "uncertain" | "session_error" | "auth_required" };
type ClientOptions = { fetch?: typeof fetch; now?: () => number; receiptTtlMs?: number; timeoutMs?: number; maxEntries?: number };
type Entry = {
  pending?: Promise<ClaimClientOutcome>;
  requestAccessToken: string;
  cacheReceipt: boolean;
  receipt?: ClaimedTicket;
  receiptAccessToken?: string;
  savedAt?: number;
};
const failed = (code: Parameters<typeof claimFailure>[0]): ClaimClientOutcome => ({ status: "error", failure: claimFailure(code) });

export function createClaimClient(options: ClientOptions = {}) {
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const receiptTtlMs = options.receiptTtlMs ?? 5 * 60 * 1000;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxEntries = options.maxEntries ?? 16;
  // Pending mutations belong to user + claim across JWT rotation/effect replay.
  // Completed display receipts remain scoped to the exact authenticated context.
  const entries = new Map<string, Entry>();
  async function send(token: string, session: ClaimSession): Promise<ClaimClientOutcome> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = (async (): Promise<ClaimClientOutcome> => {
        const response = await fetcher("/api/tickets/claim", {
          method: "POST", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ token }),
          signal: controller.signal,
        });
        if (response.status === 401) return failed("AUTH_REQUIRED");
        const parsed = parseClaimResponse(await response.json());
        // A body code alone cannot prove the mutation was rejected before RPC.
        if (parsed && !parsed.success && parsed.code === "AUTH_REQUIRED") return failed("TEMPORARY_FAILURE");
        if (response.ok && parsed?.success) return { status: "success", receipt: "claimed", ticket: parsed.ticket };
        if (!response.ok && parsed && !parsed.success) return { status: "error", failure: parsed };
        return failed("TEMPORARY_FAILURE");
      })();
      return await Promise.race([
        request,
        new Promise<ClaimClientOutcome>(resolve => {
          timeout = setTimeout(() => {
            controller.abort();
            resolve(failed("TEMPORARY_FAILURE"));
          }, timeoutMs);
        }),
      ]);
    } catch {
      return failed("TEMPORARY_FAILURE");
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
  function submit(value: unknown, session: ClaimSession | null): Promise<ClaimClientOutcome> {
    const token = normalizeClaimToken(value);
    if (!token) return Promise.resolve(failed("INVALID_REQUEST"));
    if (!session?.access_token || !session.user?.id) return Promise.resolve(failed("AUTH_REQUIRED"));
    for (const [oldKey, entry] of entries) {
      if (!entry.pending && entry.savedAt !== undefined && (now() < entry.savedAt || now() - entry.savedAt > receiptTtlMs)) entries.delete(oldKey);
    }
    const key = JSON.stringify([session.user.id, token]);
    const existing = entries.get(key);
    // Followers learn only that credentials changed, never the rejected JWT.
    // This is UI metadata, not permission to automatically retry. Cleanup runs
    // before any subsequent explicit confirmation can submit another request.
    if (existing?.pending) return existing.pending.then(outcome =>
      outcome.status === "error" && outcome.failure.code === "AUTH_REQUIRED"
        && existing.requestAccessToken !== session.access_token
        ? { ...outcome, authContextChanged: true } : outcome);
    if (existing?.receipt && existing.receiptAccessToken === session.access_token) {
      return Promise.resolve({ status: "success", receipt: "already_claimed_self", ticket: existing.receipt });
    }
    if (existing) entries.delete(key);
    if (entries.size >= maxEntries) {
      const completed = [...entries].find(([, entry]) => !entry.pending);
      if (completed) entries.delete(completed[0]);
      else return Promise.resolve(failed("TEMPORARY_FAILURE"));
    }
    const entry: Entry = { requestAccessToken: session.access_token, cacheReceipt: true };
    entries.set(key, entry);
    entry.pending = send(token, session).then(outcome => {
      if (entries.get(key) === entry) {
        if (outcome.status === "success" && entry.cacheReceipt) {
          entry.receipt = outcome.ticket;
          entry.receiptAccessToken = session.access_token;
          entry.savedAt = now();
        }
        else entries.delete(key);
        entry.pending = undefined;
      }
      return outcome;
    });
    return entry.pending;
  }
  return { submit, clear: () => {
    for (const [key, entry] of entries) {
      // Signout invalidates display caching, not an unresolved mutation lock.
      if (entry.pending) entry.cacheReceipt = false;
      else entries.delete(key);
    }
  } };
}
