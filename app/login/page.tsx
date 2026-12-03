"use client";

import Link from "next/link";
import { FormEvent, Suspense, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { authReturnHref, getTabStorage } from "@/lib/claim-auth-return";
import { signInForClaim } from "@/lib/claim-auth-flow";

function LoginContent() {
  const router = useRouter();
  const query = useSearchParams();
  const handles = query.getAll("return");
  const handle = handles.length === 1 ? handles[0] : null;
  const inFlight = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    setMessage("");
    try {
      const result = await signInForClaim(supabase.auth, { email, password }, getTabStorage(), handle);
      if (result.kind === "authenticated") router.replace(result.target);
      else setMessage(result.kind === "error" ? result.message : "Please finish confirming your account.");
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white">
      <div className="mx-auto flex min-h-screen max-w-md items-center px-6">
        <div className="w-full rounded-2xl border border-zinc-800 bg-zinc-900 p-8">
          <p className="text-sm font-semibold uppercase tracking-[0.3em] text-zinc-500">
            Nerds of Darts
          </p>

          <h1 className="mt-3 text-3xl font-bold">
            Sign in
          </h1>

          <p className="mt-2 text-sm text-zinc-400">
            {handle ? "Sign in to continue your ticket claim." : "Access your NOD account and event history."}
          </p>

          <form
            onSubmit={handleLogin}
            className="mt-8 space-y-5"
          >
            <div>
              <label
                htmlFor="email"
                className="mb-2 block text-sm font-medium"
              >
                Email
              </label>

              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(event) =>
                  setEmail(event.target.value)
                }
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="mb-2 block text-sm font-medium"
              >
                Password
              </label>

              <input
                id="password"
                type="password"
                required
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white"
              />
            </div>

            <p className="-mt-2 text-right text-sm">
              <Link href="/forgot-password" prefetch={false} className="text-zinc-300 underline">Forgot password?</Link>
            </p>

            {message && (
              <div className="rounded-lg border border-red-900 bg-red-950 p-3 text-sm text-red-300">
                {message}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-white px-4 py-3 font-semibold text-black transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? "Signing in..." : "Sign in"}
            </button>
          </form>
          <p className="mt-6 text-center text-sm text-zinc-400">
            Need an account? <Link href={authReturnHref("/signup", handle)} prefetch={false} className="text-white underline">Create account</Link>
          </p>
        </div>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense fallback={<main className="min-h-screen bg-zinc-950 p-12 text-white">Loading sign in...</main>}><LoginContent /></Suspense>;
}