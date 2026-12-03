"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { TicketQr } from "@/components/TicketPortal";
import { formatDateTime, formatTime } from "@/lib/time";

type GuestTicketData = { ticketNumber: number; status: string; qrToken: string | null; checkedInAt: string | null; ticketType: string;
  event: { name: string; slug: string; startsAt: string; status: string; location: string | null };
  participant: { firstName: string | null; lastName: string | null; phone: string | null; dietaryRequirements: string | null; dietaryConfirmed: boolean };
  registrationComplete: boolean; requirements: { phone: boolean; dietaryConfirmation: boolean }; editable: boolean;
  team: { name: string; colour: string | null; colourName: string | null } | null };
const field = "min-h-11 w-full rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100";

async function post(token: string, fields?: unknown) {
  const r = await fetch("/api/ticket-access", { method: "POST", cache: "no-store", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields ? { token, fields } : { token }) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

// Personal ticket page for guests. The token lives in the URL fragment (#t=…), which browsers never
// send to servers or in referrers; it is removed from the address bar immediately after reading.
export default function GuestTicket() {
  const token = useRef<string | null>(null);
  const [state, setState] = useState<{ status: number; ticket: GuestTicketData | null; error?: string } | null>(null);
  const [n, setN] = useState(0);
  const [f, setF] = useState<{ firstName: string; lastName: string; phone: string; dietaryRequirements: string; dietaryConfirmed: boolean } | null>(null);
  const [msg, setMsg] = useState(""); const [pending, setPending] = useState(false);
  // Opening another personal link in the same tab only changes the fragment (no page load):
  // read the new token and show that ticket instead of the previous one.
  useEffect(() => {
    const onHash = () => {
      const m = /(?:^|[#&])t=([0-9a-f]{64})(?:&|$)/.exec(window.location.hash);
      if (!m && !window.location.hash) return;
      token.current = m ? m[1] : "";
      history.replaceState(null, "", window.location.pathname);
      setState(null); setF(null); setMsg(""); setN(x => x + 1);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (token.current === null) {
      const m = /(?:^|[#&])t=([0-9a-f]{64})(?:&|$)/.exec(window.location.hash);
      token.current = m ? m[1] : "";
      if (m) history.replaceState(null, "", window.location.pathname);
    }
    let live = true;
    const t = token.current;
    (t ? post(t) : Promise.resolve({ status: 404, json: null })).then(r => {
      if (!live) return;
      const ticket = r.status === 200 ? (r.json?.ticket as GuestTicketData) : null;
      setState({ status: r.status, ticket, error: r.json?.error });
      if (ticket) setF({ firstName: ticket.participant.firstName ?? "", lastName: ticket.participant.lastName ?? "", phone: ticket.participant.phone ?? "", dietaryRequirements: ticket.participant.dietaryRequirements ?? "", dietaryConfirmed: ticket.participant.dietaryConfirmed });
    }).catch(() => { if (live) setState({ status: 503, ticket: null }); });
    return () => { live = false; };
  }, [n]);
  if (!state) return <p role="status">Loading your ticket…</p>;
  if (!state.ticket) return <div className="space-y-3"><p role="alert">{state.error ?? "This ticket link is invalid or has expired. Ask the organisers for a new one."}</p><Link className="visitor-button visitor-button-secondary" href="/events" prefetch={false}>Upcoming events</Link></div>;
  const t = state.ticket;
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!f || pending || !token.current) return; setPending(true); setMsg("");
    try {
      const r = await post(token.current, { firstName: f.firstName, lastName: f.lastName, phone: f.phone || null, dietaryRequirements: f.dietaryRequirements || null, dietaryConfirmed: f.dietaryConfirmed });
      setMsg(r.status === 200 ? "Saved — thanks!" : r.status === 409 ? "This ticket can no longer be changed." : r.status === 400 ? "Check the fields: name is required." : "Saving is temporarily unavailable. Nothing was changed.");
      if (r.status === 200) setN(x => x + 1);
    } finally { setPending(false); }
  }
  return <article className="space-y-6 rounded-2xl border border-zinc-700 p-5">
    <header className="space-y-1"><h2 className="text-2xl font-bold">{t.event.name}</h2><p>{formatDateTime(t.event.startsAt)}{t.event.location ? ` · ${t.event.location}` : ""}</p>
      <p>Ticket #{t.ticketNumber} · {t.ticketType} · {t.status === "checked_in" ? `✓ Checked in ${formatTime(t.checkedInAt)}` : t.event.status === "cancelled" ? "Event cancelled" : "Valid"}</p>
      <p>{t.registrationComplete ? "✓ Registration complete" : "✕ Please complete your details below."}</p>
      {t.team && <p className="inline-flex items-center gap-2"><span aria-hidden="true" className="inline-block h-4 w-4 rounded-full border" style={{ background: t.team.colour ?? "transparent" }} />Team <strong>{t.team.name}</strong></p>}</header>
    {t.qrToken && t.event.status !== "cancelled" && <TicketQr token={t.qrToken} number={t.ticketNumber} />}
    {t.editable && f ? <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1">First name<input className={field} required maxLength={128} value={f.firstName} onChange={e => setF({ ...f, firstName: e.target.value })} /></label>
      <label className="grid gap-1">Last name<input className={field} required maxLength={128} value={f.lastName} onChange={e => setF({ ...f, lastName: e.target.value })} /></label>
      <label className="grid gap-1">Phone {t.requirements.phone ? "(required)" : "(optional)"}<input className={field} type="tel" maxLength={32} required={t.requirements.phone} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></label>
      <label className="grid gap-1 sm:col-span-2">Dietary requirements (only for catering)<textarea className={field} maxLength={500} value={f.dietaryRequirements} onChange={e => setF({ ...f, dietaryRequirements: e.target.value })} /></label>
      {t.requirements.dietaryConfirmation && <label className="flex items-center gap-3 sm:col-span-2"><input type="checkbox" className="h-5 w-5" checked={f.dietaryConfirmed} onChange={e => setF({ ...f, dietaryConfirmed: e.target.checked })} />My dietary information above is correct (or I have none).</label>}
      <div className="sm:col-span-2"><button className="visitor-button disabled:opacity-50" disabled={pending} type="submit">{pending ? "Saving…" : "Save my details"}</button></div>
      <p role="status" aria-live="polite" className="sm:col-span-2">{msg}</p></form> : <p className="text-sm text-zinc-300">Details can no longer be changed for this ticket.</p>}
    <p className="text-sm text-zinc-300">Keep this link private: it gives access to this one ticket. Want all your tickets in one place? <Link className="underline" href="/signup" prefetch={false}>Create an account</Link> (optional).</p>
  </article>;
}
