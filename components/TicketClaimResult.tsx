import Link from "next/link";
import type { ClaimPageState } from "@/lib/ticket-claim-client";
import { CLAIM_FAILURES, type ClaimErrorCode } from "@/lib/ticket-claim-contract";

type Props = {
  state: ClaimPageState;
  onAuthenticate: (path: "/login" | "/signup") => void;
  onConfirm: () => void;
  onCheckSession: () => void;
  authInNewTab?: boolean;
};
const TITLES: Record<ClaimErrorCode, string> = {
  AUTH_REQUIRED: "Sign in to claim your ticket",
  INVALID_REQUEST: "Invalid claim link",
  INVALID_OR_USED: "Invalid or used claim link",
  EXPIRED: "Claim link expired",
  ALREADY_CLAIMED: "Ticket already claimed",
  ACCOUNT_LINK_CONFLICT: "Account linked to another participant",
  PARTICIPANT_LINK_CONFLICT: "Participant linked to another account",
  PROFILE_NOT_FOUND: "Profile not found",
  CLAIM_NOT_AVAILABLE: "Ticket unavailable",
  CLAIM_CONFLICT: "Claim could not be completed",
  TEMPORARY_FAILURE: "Claim could not be confirmed",
};
const button = "rounded-xl bg-white px-6 py-3 font-semibold text-black transition hover:bg-gray-200";
function eventTime(value: string) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Amsterdam" }).format(new Date(value));
}

export function TicketClaimResult({ state, onAuthenticate, onConfirm, onCheckSession, authInNewTab }: Props) {
  const needsAuth = state.status === "auth_required" || (state.status === "error" && state.failure.code === "AUTH_REQUIRED");
  return (
    <main className="min-h-screen bg-[#09090b] px-6 py-16 text-white">
      <div className="mx-auto max-w-2xl text-center" aria-live="polite" aria-busy={state.status === "loading" || state.status === "claiming"}>
        <p className="text-sm font-semibold uppercase tracking-[0.35em] text-gray-500">Nerds of Darts</p>
        {state.status === "loading" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Checking sign-in</h1>
            <p className="mt-4 text-gray-400">No claim is submitted until you confirm.</p>
          </>
        ) : state.status === "session_error" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Could not check sign-in</h1>
            <p className="mt-4 text-gray-400">We could not check your session. No ticket claim was submitted by this check.</p>
            <button type="button" onClick={onCheckSession} className={`mt-6 ${button}`}>Check sign-in again</button>
          </>
        ) : state.status === "ready" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Ready to claim</h1>
            <p className="mt-4 text-gray-400">Confirm to connect this ticket to your signed-in account. Ticket details will appear after a successful claim.</p>
            <p className="mt-4 text-gray-400">If you have already tried this link, check your ticket history before confirming again.</p>
            <button type="button" onClick={onConfirm} className={`mt-6 ${button}`}>Claim ticket</button>
          </>
        ) : state.status === "claiming" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Claiming your ticket</h1>
            <p className="mt-4 text-gray-400">Please wait for confirmation. Do not submit another claim.</p>
            <button type="button" disabled className={`mt-6 ${button}`}>Claiming…</button>
          </>
        ) : state.status === "uncertain" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Claim outcome uncertain</h1>
            <p className="mt-4 text-gray-400">The previous request may have succeeded. Check your ticket history before trying again. Leaving or refreshing this page does not cancel a request already sent.</p>
            <button type="button" onClick={onConfirm} className={`mt-6 ${button}`}>Try again</button>
          </>
        ) : state.status === "success" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">{state.receipt === "claimed" ? "Ticket claimed" : "Already claimed in this session"}</h1>
            <p className="mt-4 text-gray-400">Your ticket claim was confirmed for this signed-in session. Your ticket is connected to your account.</p>
            <dl className="mt-8 space-y-5 rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-left">
              <div><dt className="text-sm text-gray-500">Event</dt><dd className="mt-1 text-xl font-semibold">{state.ticket.event.name}</dd></div>
              <div><dt className="text-sm text-gray-500">Starts (Amsterdam time)</dt><dd><time dateTime={state.ticket.event.starts_at}>{eventTime(state.ticket.event.starts_at)}</time></dd></div>
              {state.ticket.event.ends_at && <div><dt className="text-sm text-gray-500">Ends (Amsterdam time)</dt><dd><time dateTime={state.ticket.event.ends_at}>{eventTime(state.ticket.event.ends_at)}</time></dd></div>}
              <div><dt className="text-sm text-gray-500">Participant</dt><dd>{`${state.ticket.player.first_name} ${state.ticket.player.last_name}`.trim() || "Participant"}</dd></div>
              <div><dt className="text-sm text-gray-500">Ticket</dt><dd>#{state.ticket.ticket_number}</dd></div>
              <div><dt className="text-sm text-gray-500">Claim status</dt><dd>Connected to your account</dd></div>
            </dl>
          </>
        ) : needsAuth ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">Sign in to claim your ticket</h1>
            <p className="mt-4 text-gray-400">Log in or create an account. We will return you to this claim link after you sign in. You must then press Claim ticket to confirm.</p>
            {authInNewTab && <div role="status" className="mt-4 text-amber-200">
              <p>Your browser could not save the return link. Keep this original ticket tab open, sign in in the new tab, then check again here.</p>
              <Link href="/login" target="_blank" rel="noopener noreferrer" prefetch={false} className="mt-2 inline-block underline">Open sign in in another tab</Link>
            </div>}
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <button type="button" onClick={() => onAuthenticate("/login")} className={button}>Log in</button>
              <button type="button" onClick={() => onAuthenticate("/signup")} className={button}>Create account</button>
            </div>
            <button type="button" onClick={onCheckSession} className="mt-6 text-sm underline">I&apos;ve signed in — check again</button>
          </>
        ) : state.status === "error" ? (
          <>
            <h1 className="mt-8 text-4xl font-bold">{TITLES[state.failure.code]}</h1>
            <p className="mt-4 text-gray-400">{CLAIM_FAILURES[state.failure.code].error}</p>
            {(state.failure.code === "TEMPORARY_FAILURE" || state.failure.code === "CLAIM_CONFLICT") && (
              <button type="button" onClick={onConfirm} className={`mt-6 ${button}`}>Try again</button>
            )}
          </>
        ) : null}
        {state.status !== "loading" && <Link href="/account" prefetch={false} className="mt-8 inline-block rounded-xl border border-white/20 px-6 py-3 font-semibold hover:bg-white/10">{state.status === "uncertain" ? "Check my ticket history" : "View my account"}</Link>}
      </div>
    </main>
  );
}
