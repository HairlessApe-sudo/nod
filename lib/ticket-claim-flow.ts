import type { ClaimClientOutcome, ClaimPageState, ClaimSession } from "@/lib/ticket-claim-client";
import { claimFailure, normalizeClaimToken } from "@/lib/ticket-claim-contract";

type Options = {
  token: unknown;
  getSession: () => Promise<{ data: { session: ClaimSession | null }; error: unknown }>;
  submit: (token: string, session: ClaimSession) => Promise<ClaimClientOutcome>;
  publish: (state: ClaimPageState) => void;
  clear?: () => void;
};

// Session observation is read-only. Only confirm(), wired to a user action,
// can submit a mutation. Neither SDK events nor request outcomes call confirm().
export function createClaimJourney(options: Options) {
  let generation = 0;
  let revision = 0;
  let disposed = false;
  let session: ClaimSession | null | undefined;
  let pending = false;
  let rejectedAccessToken: string | undefined;
  let state: ClaimPageState = { status: "loading" };
  const publish = (next: ClaimPageState) => { state = next; options.publish(next); };
  const validToken = () => {
    const token = normalizeClaimToken(options.token);
    if (!token) publish({ status: "error", failure: claimFailure("INVALID_REQUEST") });
    return token;
  };

  function acceptSession(next: ClaimSession | null) {
    if (disposed) return;
    const changedAccount = session !== undefined && (session?.user.id ?? null) !== (next?.user.id ?? null);
    if (changedAccount) {
      generation++;
      pending = false;
      rejectedAccessToken = undefined;
      options.clear?.();
    }
    session = next;
    if (!validToken()) return;
    if (!session || session.access_token === rejectedAccessToken) {
      publish({ status: "auth_required" });
      return;
    }
    if (!changedAccount && (pending || state.status === "success" || state.status === "uncertain"
      || state.status === "error")) return;
    publish({ status: "ready" });
  }

  async function run(provided?: ClaimSession | null) {
    if (disposed || pending) return;
    const current = ++revision;
    if (!validToken()) return;
    try {
      const auth = provided === undefined ? await options.getSession() : { data: { session: provided }, error: null };
      if (disposed || current !== revision) return;
      if (auth.error) throw new Error("Session discovery failed");
      acceptSession(auth.data.session);
    } catch {
      if (!disposed && current === revision) {
        if (state.status !== "success" && state.status !== "uncertain") publish({ status: "session_error" });
      }
    }
  }

  async function confirm(renderedState?: ClaimPageState) {
    if (disposed || pending) return;
    // Bind UI consent to the exact state the user saw, not a newer account,
    // replacement journey or uncertain outcome behind a queued old click.
    if (renderedState !== undefined && renderedState !== state) return;
    if (state.status !== "ready" && state.status !== "uncertain"
      && !(state.status === "error" && state.failure.code === "CLAIM_CONFLICT")) return;
    const token = validToken();
    if (!token) return;
    if (!session || session.access_token === rejectedAccessToken) {
      publish({ status: "auth_required" });
      return;
    }
    const current = generation;
    const active = () => !disposed && current === generation;
    const attempted = session;
    revision++; // Ignore Auth snapshots requested before this explicit action.
    pending = true;
    publish({ status: "claiming" });
    try {
      const outcome = await options.submit(token, attempted);
      if (!active()) return;
      if (outcome.status === "error" && outcome.failure.code === "AUTH_REQUIRED") {
        // A refreshed session can become ready, but even a known pre-RPC 401
        // requires another explicit click. Never automatically submit again.
        if (session?.access_token !== attempted.access_token || outcome.authContextChanged) {
          publish({ status: "ready" });
        } else {
          rejectedAccessToken = attempted.access_token;
          publish({ status: "auth_required" });
        }
      } else if (outcome.status === "error" && outcome.failure.code === "TEMPORARY_FAILURE") {
        publish({ status: "uncertain" });
      } else publish(outcome);
    } catch {
      if (active()) publish({ status: "uncertain" });
    } finally {
      if (active()) pending = false;
    }
  }

  function onSession(event: string, next: ClaimSession | null) {
    if (disposed) return;
    if (event === "INITIAL_SESSION" && session !== undefined) return;
    revision++;
    if (event === "SIGNED_OUT") options.clear?.();
    acceptSession(event === "SIGNED_OUT" ? null : next);
  }
  return { run, confirm, onSession, dispose: () => { disposed = true; generation++; revision++; } };
}
