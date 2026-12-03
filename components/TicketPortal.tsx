"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { supabase } from "@/lib/supabase";
import { ticketQrPayload } from "@/lib/ops-contract";
import { formatDateTime, formatDay, formatTime } from "@/lib/time";

type ScheduleItem = { title: string; description: string | null; startsAt: string; endsAt: string | null; location: string | null; forEveryone: boolean; forMyTeam: boolean };
type PortalTicket = {
  ticketId: string; ticketNumber: number; status: string; qrToken: string | null; checkedInAt: string | null; ticketType: string;
  event: { id: string; name: string; slug: string; startsAt: string; endsAt: string | null; status: string; location: string | null; address: string | null };
  participant: { firstName: string | null; lastName: string | null; phone: string | null; dietaryRequirements: string | null; dietaryConfirmed: boolean };
  registrationComplete: boolean; requirements: { phone: boolean; dietaryConfirmation: boolean }; editable: boolean;
  team: { name: string; colour: string | null; colourName: string | null } | null; schedule: ScheduleItem[];
};
const field = "min-h-11 w-full rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100";

async function call(method: "GET" | "PATCH", body?: unknown) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { status: 401, json: null };
  const r = await fetch("/api/account/tickets", { method, cache: "no-store", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

export function TicketQr({ token, number }: { token: string; number: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const payload = ticketQrPayload(token);
    if (!payload) return;
    let live = true;
    QRCode.toDataURL(payload, { errorCorrectionLevel: "M", margin: 2, width: 240 }).then(url => { if (live) setSrc(url); }).catch(() => { if (live) setSrc(null); });
    return () => { live = false; };
  }, [token]);
  return src ? <figure className="w-fit rounded-xl bg-white p-2">
    {/* eslint-disable-next-line @next/next/no-img-element -- locally generated data URL; next/image adds nothing */}
    <img src={src} width={240} height={240} alt={`Check-in QR code for ticket ${number}`} /><figcaption className="text-center text-sm text-zinc-900">Ticket #{number}</figcaption></figure> : null;
}

function ParticipantForm({ ticket, onSaved }: { ticket: PortalTicket; onSaved: () => void }) {
  const p = ticket.participant;
  const [f, setF] = useState({ firstName: p.firstName ?? "", lastName: p.lastName ?? "", phone: p.phone ?? "", dietaryRequirements: p.dietaryRequirements ?? "", dietaryConfirmed: p.dietaryConfirmed });
  const [message, setMessage] = useState(""); const [pending, setPending] = useState(false); const lock = useRef(false);
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (lock.current) return; lock.current = true; setPending(true); setMessage("");
    try {
      const r = await call("PATCH", { ticketId: ticket.ticketId, fields: { firstName: f.firstName, lastName: f.lastName, phone: f.phone || null, dietaryRequirements: f.dietaryRequirements || null, dietaryConfirmed: f.dietaryConfirmed } });
      setMessage(r.status === 200 ? "Saved." : r.status === 400 ? "Check the fields: name is required and phone may only contain digits, spaces, +, ( ) and -." : r.status === 409 ? "This ticket can no longer be changed (event started, cancelled or ticket used)." : r.status === 401 ? "Please sign in again." : "Saving is temporarily unavailable. Nothing was changed.");
      if (r.status === 200) onSaved();
    } catch { setMessage("Saving is temporarily unavailable. Nothing was changed."); }
    finally { lock.current = false; setPending(false); }
  }
  return <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
    <label className="grid gap-1">First name<input className={field} required maxLength={128} autoComplete="given-name" value={f.firstName} onChange={e => setF({ ...f, firstName: e.target.value })} /></label>
    <label className="grid gap-1">Last name<input className={field} required maxLength={128} autoComplete="family-name" value={f.lastName} onChange={e => setF({ ...f, lastName: e.target.value })} /></label>
    <label className="grid gap-1">Phone {ticket.requirements.phone ? "(required for this event)" : "(optional)"}<input className={field} type="tel" maxLength={32} autoComplete="tel" required={ticket.requirements.phone} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></label>
    <label className="grid gap-1 sm:col-span-2">Dietary requirements (only used for catering; leave empty if none)<textarea className={field} maxLength={500} value={f.dietaryRequirements} onChange={e => setF({ ...f, dietaryRequirements: e.target.value })} /></label>
    {ticket.requirements.dietaryConfirmation && <label className="flex items-center gap-3 sm:col-span-2"><input type="checkbox" className="h-5 w-5" checked={f.dietaryConfirmed} onChange={e => setF({ ...f, dietaryConfirmed: e.target.checked })} />I confirm my dietary requirements above are correct (or that I have none).</label>}
    <div className="sm:col-span-2"><button className="visitor-button disabled:opacity-50" type="submit" disabled={pending}>{pending ? "Saving…" : "Save my details"}</button></div>
    <p role="status" aria-live="polite" className="sm:col-span-2">{message}</p>
  </form>;
}

export default function TicketPortal() {
  const [state, setState] = useState<{ status: number; tickets: PortalTicket[]; at: number } | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    call("GET").then(r => { if (live) setState({ status: r.status, tickets: r.status === 200 && Array.isArray(r.json?.tickets) ? r.json.tickets : [], at: Date.now() }); })
      .catch(() => { if (live) setState({ status: 503, tickets: [], at: Date.now() }); });
    return () => { live = false; };
  }, [n]);
  if (!state) return <p role="status">Loading your tickets…</p>;
  if (state.status === 401) return <div className="space-y-3"><p>Sign in to see the tickets you have claimed.</p><Link href="/login" prefetch={false} className="visitor-button">Log in</Link></div>;
  if (state.status !== 200) return <p role="alert">Your tickets cannot be loaded right now. Please try again later.</p>;
  if (!state.tickets.length) return <div className="space-y-3"><p>No claimed tickets yet. Received a ticket link from the person who bought your ticket? Open it to claim your ticket.</p><Link href="/events" prefetch={false} className="visitor-button visitor-button-secondary">See upcoming events</Link></div>;
  // Upcoming first (soonest first), then past events (most recent first). An event counts as past once it has ended.
  const now = state.at;
  const endOf = (t: PortalTicket) => Date.parse(t.event.endsAt ?? t.event.startsAt);
  const upcoming = state.tickets.filter(t => endOf(t) >= now).sort((a, b) => Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt));
  const past = state.tickets.filter(t => endOf(t) < now);
  return <div className="space-y-12">
    <section aria-labelledby="my-upcoming" className="space-y-6"><h2 id="my-upcoming" className="text-xl font-semibold text-zinc-300">Upcoming events</h2>
      {upcoming.length ? <div className="space-y-10">{upcoming.map(renderTicket)}</div> : <p>No upcoming events yet. <Link href="/events" prefetch={false} className="underline">See what is planned</Link>.</p>}</section>
    {past.length > 0 && <section aria-labelledby="my-past" className="space-y-6"><h2 id="my-past" className="text-xl font-semibold text-zinc-300">Past events</h2>
      <p className="text-sm text-zinc-400">Checked in at {past.filter(t => t.status === "checked_in").length} of {past.length} past {past.length === 1 ? "event ticket" : "event tickets"}.</p>
      <div className="space-y-10">{past.map(renderTicket)}</div></section>}
  </div>;
  function renderTicket(t: PortalTicket) { return <article key={t.ticketId} className="space-y-5 rounded-2xl border border-zinc-700 p-5" aria-labelledby={`t-${t.ticketId}`}>
    <header className="space-y-1"><h3 id={`t-${t.ticketId}`} className="text-2xl font-bold">{t.event.name}</h3>
      <p>{formatDateTime(t.event.startsAt)}{t.event.location ? ` · ${t.event.location}` : ""}{t.event.address ? `, ${t.event.address}` : ""}</p>
      <p>Ticket #{t.ticketNumber} · {t.ticketType} · {t.status === "checked_in" ? `✓ Checked in ${formatTime(t.checkedInAt)}` : t.event.status === "cancelled" ? "Event cancelled" : "Valid"}</p>
      <p>{t.registrationComplete ? "✓ Registration complete" : "✕ Registration incomplete — please complete your details below."}</p>
      {t.team && <p className="inline-flex items-center gap-2"><span aria-hidden="true" className="inline-block h-4 w-4 rounded-full border" style={{ background: t.team.colour ?? "transparent" }} />Team: <strong>{t.team.name}</strong>{t.team.colourName ? ` (${t.team.colourName})` : ""}</p>}</header>
    {t.qrToken && t.event.status !== "cancelled" && <div className="space-y-2"><h3 className="font-semibold">Show this at check-in</h3><TicketQr token={t.qrToken} number={t.ticketNumber} /><p className="text-sm text-zinc-300">The code contains only a random ticket reference, no personal details. Staff can also look up your ticket number.</p></div>}
    {t.schedule.length > 0 && <section className="space-y-2"><h3 className="font-semibold">Programme</h3><ul className="divide-y divide-zinc-800">{t.schedule.map((s, i) => <li key={i} className={`py-2 ${s.forMyTeam ? "font-semibold" : ""}`}><span className="text-zinc-300">{formatDay(s.startsAt)} {formatTime(s.startsAt)}{s.endsAt ? `–${formatTime(s.endsAt)}` : ""}</span> · {s.title}{s.location ? ` · ${s.location}` : ""} {s.forMyTeam ? "(your team)" : s.forEveryone ? "(everyone)" : "(other teams)"}</li>)}</ul></section>}
    {t.editable ? <section className="space-y-2"><h3 className="font-semibold">Your participant details</h3><ParticipantForm ticket={t} onSaved={() => setN(x => x + 1)} /></section> : <p className="text-sm text-zinc-300">Details can no longer be changed for this ticket.</p>}
  </article>; }
}
