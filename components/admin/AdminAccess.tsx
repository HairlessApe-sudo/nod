"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

export default function AdminAccess({ state }: { state: "sign_in" | "forbidden" | "unavailable" | "session_changed" }) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  async function verify() {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setMessage("");
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) { setMessage("Sign in first, then explicitly verify your admin access."); return; }
      const response = await fetch("/api/admin/session", {
        method: "POST", credentials: "include", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.success === true) window.location.reload();
      else setMessage(response.status === 401 ? "Sign in again, then verify access." : response.status === 403 ? "Forbidden: this account does not have admin access." : "Administration unavailable. Required server authorization may not be installed. No changes were submitted.");
    } catch { setMessage("Administration unavailable. Verify again explicitly when ready."); }
    finally { lock.current = false; setPending(false); }
  }
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-16 text-zinc-100">
    <p className="text-sm uppercase tracking-widest text-zinc-400">Nerds of Darts · Administration</p>
    <h1 className="text-3xl font-bold">{state === "session_changed" ? "Verify administration access again" : state === "forbidden" ? "Forbidden" : state === "unavailable" ? "Administration unavailable" : "Sign in to administration"}</h1>
    {state === "session_changed" && <p role="alert">Sign in and explicitly verify access after signing out or changing accounts. Previous administration data has been hidden. Successful verification reloads a fresh workspace; unsaved edits are discarded and changes are not replayed.</p>}
    <p>{state === "forbidden" ? "Your account is not authorized. An existing authorized administrator must manage roles on the server." : state === "unavailable" ? "Required server authorization is unavailable. Pending SQL setup must be completed before administration can be used." : "Use the existing sign-in page, then return here to verify access. Signing in does not grant an admin role."}</p>
    <div className="flex flex-wrap gap-3">
      <Link href="/login" prefetch={false} className="visitor-button visitor-button-secondary">Sign in</Link>
      <button type="button" className="visitor-button disabled:opacity-50" disabled={pending} onClick={verify}>{pending ? "Verifying…" : "Verify admin access"}</button>
      <Link href="/" prefetch={false} className="visitor-button visitor-button-secondary">Visitor site</Link>
    </div>
    <p role="status" aria-live="polite">{message}</p>
  </main>;
}
