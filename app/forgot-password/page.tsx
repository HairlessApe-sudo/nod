"use client";

import Link from "next/link";
import { FormEvent, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { recoveryErrorMessage } from "@/lib/password-recovery";

// Same confirmation whether or not an account exists, so the form never reveals who has one.
export default function ForgotPasswordPage() {
  const inFlight = useRef(false);
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setState("sending");
    setMessage("");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: new URL("/reset-password", window.location.origin).toString(),
      });
      if (error && (error.status === 429 || /rate_limit/.test(error.code ?? ""))) {
        setMessage(recoveryErrorMessage(error));
        setState("idle");
      } else {
        setState("sent");
      }
    } catch {
      setMessage("Something went wrong. Please try again.");
      setState("idle");
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white">
      <div className="mx-auto flex min-h-screen max-w-md items-center px-6">
        <div className="w-full rounded-2xl border border-zinc-800 bg-zinc-900 p-8">
          <p className="text-sm font-semibold uppercase tracking-[0.3em] text-zinc-500">Nerds of Darts</p>
          <h1 className="mt-3 text-3xl font-bold">Forgot your password?</h1>
          {state === "sent" ? (
            <div role="status" className="mt-6 space-y-4 text-zinc-300">
              <p>If an account exists for <strong className="text-white">{email.trim()}</strong>, we have sent a link to choose a new password.</p>
              <p>The link works once and expires after a short time. Check your spam folder if you do not see it within a few minutes.</p>
              <p><Link href="/login" prefetch={false} className="text-white underline">Back to sign in</Link></p>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-5">
              <p className="text-sm text-zinc-400">Enter the email address of your NOD account. We will send you a link to choose a new password.</p>
              <div>
                <label htmlFor="email" className="mb-2 block text-sm font-medium">Email</label>
                <input id="email" type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white" />
              </div>
              {message && <div role="alert" className="rounded-lg border border-red-900 bg-red-950 p-3 text-sm text-red-300">{message}</div>}
              <button type="submit" disabled={state === "sending"}
                className="w-full rounded-lg bg-white px-4 py-3 font-semibold text-black transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50">
                {state === "sending" ? "Sending..." : "Send reset link"}
              </button>
              <p className="text-center text-sm text-zinc-400"><Link href="/login" prefetch={false} className="text-white underline">Back to sign in</Link></p>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
