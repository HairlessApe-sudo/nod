"use client";

import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { MIN_PASSWORD_LENGTH, parseRecoveryLink, passwordProblem, recoveryErrorMessage } from "@/lib/password-recovery";

type State = "checking" | "ready" | "expired" | "invalid" | "saving" | "done";

// Opened from the Supabase recovery email. Only a genuine recovery session (from the link)
// may set a new password here; the link data is removed from the address bar at once.
export default function ResetPasswordPage() {
  const inFlight = useRef(false);
  const [state, setState] = useState<State>("checking");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    const link = parseRecoveryLink(window.location.href);
    const ready = () => { if (active) setState(s => (s === "checking" ? "ready" : s)); };
    // Creating the listener starts the Supabase client, which reads the recovery fragment itself.
    const { data: listener } = supabase.auth.onAuthStateChange(event => { if (event === "PASSWORD_RECOVERY") ready(); });
    (async () => {
      try {
        if (link.kind === "error") { if (active) setState(link.reason); return; }
        if (link.kind === "none") { if (active) setState("invalid"); return; }
        if (link.kind === "code") {
          const { error } = await supabase.auth.exchangeCodeForSession(link.code);
          if (!active) return;
          if (error) { setState("expired"); return; }
          ready();
          return;
        }
        // Implicit flow: getSession waits until the client has processed the fragment.
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        if (data.session) ready(); else setState("expired");
      } catch {
        if (active) setState("expired");
      } finally {
        // Remove the one-time link data from the address bar and history.
        window.history.replaceState(null, "", "/reset-password");
      }
    })();
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const problem = passwordProblem(password, confirmation);
    if (problem) { setMessage(problem); return; }
    inFlight.current = true;
    setState("saving");
    setMessage("");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setMessage(recoveryErrorMessage(error));
        setState(error.status === 401 || error.status === 403 || error.code === "session_not_found" ? "expired" : "ready");
        return;
      }
      // Sign out everywhere so the recovery session cannot be reused; sign in with the new password.
      await supabase.auth.signOut({ scope: "global" }).catch(() => undefined);
      setState("done");
    } catch {
      setMessage("Something went wrong. Please try again.");
      setState("ready");
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white">
      <div className="mx-auto flex min-h-screen max-w-md items-center px-6">
        <div className="w-full rounded-2xl border border-zinc-800 bg-zinc-900 p-8">
          <p className="text-sm font-semibold uppercase tracking-[0.3em] text-zinc-500">Nerds of Darts</p>
          <h1 className="mt-3 text-3xl font-bold">Choose a new password</h1>
          {state === "checking" && <p role="status" className="mt-6 text-zinc-300">Checking your reset link…</p>}
          {(state === "expired" || state === "invalid") && (
            <div role="alert" className="mt-6 space-y-4 text-zinc-300">
              <p>{state === "expired" ? "This reset link has expired or has already been used." : "This reset link is not valid."}</p>
              <p><Link href="/forgot-password" prefetch={false} className="text-white underline">Request a new reset link</Link></p>
            </div>
          )}
          {state === "done" && (
            <div role="status" className="mt-6 space-y-4 text-zinc-300">
              <p>Your password has been changed. For your security you have been signed out on all devices.</p>
              <p><Link href="/login" prefetch={false} className="text-white underline">Sign in with your new password</Link></p>
            </div>
          )}
          {(state === "ready" || state === "saving") && (
            <form onSubmit={submit} className="mt-6 space-y-5">
              <div>
                <label htmlFor="password" className="mb-2 block text-sm font-medium">New password</label>
                <input id="password" type="password" required minLength={MIN_PASSWORD_LENGTH} maxLength={72} autoComplete="new-password"
                  value={password} onChange={e => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white" />
                <p className="mt-2 text-xs text-zinc-500">At least {MIN_PASSWORD_LENGTH} characters.</p>
              </div>
              <div>
                <label htmlFor="confirmation" className="mb-2 block text-sm font-medium">Repeat new password</label>
                <input id="confirmation" type="password" required autoComplete="new-password"
                  value={confirmation} onChange={e => setConfirmation(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white" />
              </div>
              {message && <div role="alert" className="rounded-lg border border-red-900 bg-red-950 p-3 text-sm text-red-300">{message}</div>}
              <button type="submit" disabled={state === "saving"}
                className="w-full rounded-lg bg-white px-4 py-3 font-semibold text-black transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50">
                {state === "saving" ? "Saving..." : "Save new password"}
              </button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
