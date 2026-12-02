"use client";

import { useRef, useState } from "react";

const field = "min-h-11 w-full rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100";

export default function WaitlistForm({ eventId }: { eventId: string }) {
  const [name, setName] = useState(""); const [email, setEmail] = useState("");
  const [message, setMessage] = useState(""); const [done, setDone] = useState(false); const [pending, setPending] = useState(false);
  const lock = useRef(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (lock.current) return; lock.current = true; setPending(true); setMessage("");
    try {
      const r = await fetch("/api/waitlist", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId, name, email }) });
      const json = await r.json().catch(() => null);
      if (r.ok && json?.result === "registered") { setDone(true); setMessage("Thanks — you are on the waitlist. If places become available, NOD will contact you personally. This is not a ticket reservation."); }
      else if (r.ok && json?.result === "tickets_available") setMessage("Tickets are available again. Please choose tickets above.");
      else setMessage(typeof json?.error === "string" ? json.error : "The waitlist is temporarily unavailable.");
    } catch { setMessage("The waitlist is temporarily unavailable."); }
    finally { lock.current = false; setPending(false); }
  }
  return <div className="space-y-4 rounded-xl border border-zinc-700 p-5">
    <h3 className="text-xl font-semibold">Join the waitlist</h3>
    <p className="text-zinc-300">We only use your name and email to contact you if places become available. No account needed.</p>
    {!done && <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1">Name<input className={field} required maxLength={160} autoComplete="name" value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="grid gap-1">Email<input className={field} required type="email" maxLength={254} autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
      <div className="sm:col-span-2"><button type="submit" className="visitor-button disabled:opacity-50" disabled={pending}>{pending ? "Sending…" : "Add me to the waitlist"}</button></div>
    </form>}
    <p role="status" aria-live="polite">{message}</p>
  </div>;
}
