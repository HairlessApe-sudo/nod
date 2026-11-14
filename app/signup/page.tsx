"use client";

import Link from "next/link";
import { FormEvent, Suspense, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { authReturnHref, getTabStorage } from "@/lib/claim-auth-return";
import { signUpForClaim } from "@/lib/claim-auth-flow";

function SignupContent() {
  const router = useRouter();
  const query = useSearchParams();
  const handles = query.getAll("return");
  const handle = handles.length === 1 ? handles[0] : null;
  const inFlight = useRef(false);
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSignup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || confirmationRequired) return;
    inFlight.current = true;
    setLoading(true);
    setMessage("");
    try {
      const result = await signUpForClaim(supabase.auth, { email, password, name }, getTabStorage(), handle);
      if (result.kind === "authenticated") router.replace(result.target);
      else if (result.kind === "confirmation_required") {
        setConfirmationRequired(true);
        setPassword("");
      } else setMessage(result.message);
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
            Create your NOD account
          </h1>

          <p className="mt-2 text-sm text-zinc-400">
            Keep track of your tickets, events and team history.
          </p>

          <form
            hidden={confirmationRequired}
            onSubmit={handleSignup}
            className="mt-8 space-y-5"
          >
            <div>
              <label
                htmlFor="name"
                className="mb-2 block text-sm font-medium"
              >
                Name
              </label>

              <input
                id="name"
                type="text"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white"
              />
            </div>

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
                onChange={(event) => setEmail(event.target.value)}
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
                minLength={8}
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-white"
              />
            </div>

            {message && (
              <div className="rounded-lg border border-zinc-700 bg-zinc-950 p-3 text-sm text-zinc-300">
                {message}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || confirmationRequired}
              className="w-full rounded-lg bg-white px-4 py-3 font-semibold text-black hover:bg-zinc-200 disabled:opacity-50"
            >
              {loading ? "Creating account..." : "Create account"}
            </button>
          </form>
          {confirmationRequired && <div role="status" className="mt-6 rounded-xl border border-zinc-700 p-4 text-zinc-300">
            Check your email to confirm your account. After confirming, return to this tab and sign in below{handle ? " to continue your claim" : ""}.
            {handle && " Keep the original ticket link if you change browsers or tabs."}
          </div>}

          <p className="mt-6 text-center text-sm text-zinc-500">
            Already have an account?{" "}
            <Link
              href={authReturnHref("/login", handle)}
              prefetch={false}
              className="text-white hover:underline"
            >
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}

export default function SignupPage() {
  return <Suspense fallback={<main className="min-h-screen bg-zinc-950 p-12 text-white">Loading registration...</main>}><SignupContent /></Suspense>;
}