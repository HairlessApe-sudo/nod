"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { formatEuro } from "@/lib/money";
import { amsterdamLocalToIso, formatDateTime, formatDay, formatTime, isoToAmsterdamLocal } from "@/lib/time";

const control = "min-h-11 rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100 disabled:opacity-50";
const button = "visitor-button visitor-button-secondary disabled:opacity-50";
const primary = "visitor-button disabled:opacity-50";
const cell = "border-t border-zinc-700 p-2 align-top";
import { OPS_TABS, type OpsTab } from "@/lib/ops-contract";
const TAB_LABELS: Record<OpsTab, string> = { finance: "Finance",  overview: "Tickets & orders", participants: "Participants", checkin: "Check-in", teams: "Teams", schedule: "Programme & games", waitlist: "Waitlist", audit: "History" };
const TAB_CAPABILITY: Record<OpsTab, string> = { finance: "orders.read",  overview: "inventory.read", participants: "participants.read", checkin: "checkin", teams: "participants.read", schedule: "events.read", waitlist: "waitlist.read", audit: "audit.read" };

type Json = { [key: string]: unknown };
type Inventory = { eventName: string; eventStatus: string; startsAt: string; totals: Record<string, number | null>; actions: string[];
  ticketTypes: { id: string; name: string; priceCents: number; capacity: number | null; active: boolean; confirmed: number; pending: number; expiredHolds: number; inReview: number; issuedTickets: number; cancelledTickets: number; available: number | null }[] };
type OrderRow = { id: string; orderNumber: number; eventName: string | null; purchaserEmail: string; createdAt: string; quantity: number; totalCents: number; status: string; inventoryState: string; paymentStatus: string | null; ticketsIssued: number; cancelled: boolean; warnings: string[] };
type Participant = { ticketId: string; ticketNumber: number; ticketType: string; name: string | null; status: string; claimed: boolean; registrationComplete: boolean; checkedInAt: string | null; teamId: string | null; teamName: string | null; teamColour: string | null; teamConfirmed?: boolean };
type Team = { id: string; name: string; colourId: string | null; colourName: string | null; colour: string | null; size: number };
type Colour = { id: string; name: string; colour: string | null };
type Entry = { id: string; title: string; description: string | null; startsAt: string; endsAt: string; location: string | null; gameId: string | null; published: boolean; notes: string | null; teamIds: string[] };
type Game = { id: string; name: string; shortDescription: string | null; durationMinutes: number | null; linked: boolean };

const MESSAGES: Record<number, string> = {
  400: "Check the fields and try again. Nothing was changed.", 401: "Sign in again and verify access at /admin.",
  403: "Your account is not authorised for this action.", 404: "Not found.",
  409: "This changed in the meantime or conflicts with existing data. Reload and review.",
  503: "Unavailable: the operations database functions may not be installed yet, or hosted writes are disabled. No change was confirmed.",
};
class OpsError extends Error { constructor(public status: number) { super(MESSAGES[status] ?? MESSAGES[503]); } }
async function ops<T = Json>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new OpsError(401);
    response = await fetch(`/api/admin/ops/${path}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", credentials: "include",
      referrerPolicy: "no-referrer", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch (e) { throw e instanceof OpsError ? e : new OpsError(503); }
  if (!response.ok) throw new OpsError(MESSAGES[response.status] ? response.status : 503);
  const json = await response.json().catch(() => null);
  if (!json || json.success !== true) throw new OpsError(503);
  return json as T;
}
function useOps<T>(path: string | null) {
  const [n, setN] = useState(0);
  const key = `${path}:${n}`;
  const [state, setState] = useState<{ key: string; data: T | null; error: string } | null>(null);
  useEffect(() => {
    let live = true;
    if (!path) return;
    ops<T>(path).then(data => { if (live) setState({ key, data, error: "" }); })
      .catch(e => { if (live) setState({ key, data: null, error: e instanceof OpsError ? e.message : MESSAGES[503] }); });
    return () => { live = false; };
  }, [path, key]);
  const current = state?.key === key ? state : null;
  return { data: current?.data ?? null, error: current?.error ?? "", loading: !!path && !current, reload: () => setN(x => x + 1) };
}
function useAction() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  async function run<T>(fn: () => Promise<T>, success?: string): Promise<T | null> {
    if (lock.current) return null;
    lock.current = true; setPending(true); setMessage("");
    try { const r = await fn(); if (success) setMessage(success); return r; }
    catch (e) { setMessage(e instanceof OpsError ? e.message : MESSAGES[503]); return null; }
    finally { lock.current = false; setPending(false); }
  }
  return { pending, message, run };
}
const Status = ({ text }: { text: string }) => (text ? <p role="status" aria-live="polite" className="rounded-lg border border-zinc-600 p-3">{text}</p> : null);
const Swatch = ({ colour, label }: { colour: string | null; label?: string | null }) => (
  <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="inline-block h-4 w-4 rounded-full border border-zinc-400" style={{ background: colour ?? "transparent" }} />{label ?? "—"}</span>);
const WARNING_TEXT: Record<string, string> = {
  reconciliation_required: "Payment received but no tickets issued (capacity or order state). Needs reconciliation.",
  paid_without_tickets: "Paid order without tickets.", ticket_count_mismatch: "Issued tickets do not match the ordered quantity.",
  event_cancelled_with_payment: "Event cancelled while this order is paid. Decide on refund manually.",
};

function Overview({ eventId }: { eventId: string }) {
  const { data, error, loading, reload } = useOps<Inventory>(`events/${eventId}/inventory`);
  if (loading) return <p role="status">Loading…</p>;
  if (error || !data) return <p role="alert">{error}</p>;
  const t = data.totals;
  return <section className="space-y-5" aria-label="Ticket inventory">
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{[["Confirmed tickets", t.confirmed], ["Pending reservations", t.pending], ["Available", t.available ?? "No event limit"], ["Event capacity", t.capacity ?? "No limit"],
      ["Awaiting reconciliation", t.inReview], ["Expired reservations", t.expiredHolds], ["Issued tickets", t.issuedTickets], ["Cancelled/refunded tickets", t.cancelledTickets]].map(([label, value]) =>
      <div key={String(label)} className="rounded-lg border border-zinc-700 p-3"><dt className="text-sm text-zinc-300">{label}</dt><dd className="text-2xl font-semibold">{String(value)}</dd></div>)}</dl>
    {data.actions.length > 0 && <div role="alert" className="rounded-lg border border-amber-500 p-3"><h3 className="font-semibold">Follow-up required</h3><ul className="list-disc pl-5">{data.actions.map(a => <li key={a}>{a}</li>)}</ul></div>}
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Ticket types</caption>
      <thead><tr>{["Ticket type", "Price", "Capacity", "Confirmed", "Pending", "Available", "Review", "Active"].map(h => <th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead>
      <tbody>{data.ticketTypes.map(tt => <tr key={tt.id}>{[tt.name, formatEuro(tt.priceCents), tt.capacity ?? "No type limit", tt.confirmed, tt.pending, tt.available ?? "—", tt.inReview, tt.active ? "Yes" : "No"].map((v, i) => <td key={i} className={cell}>{String(v)}</td>)}</tr>)}</tbody></table></div>
    {!data.ticketTypes.length && <p>No ticket types yet. Add them in the event configuration.</p>}
    <button type="button" className={button} onClick={reload}>Refresh</button>
  </section>;
}

function Orders({ eventId }: { eventId: string | null }) {
  const [page, setPage] = useState(1); const [filter, setFilter] = useState("all"); const [q, setQ] = useState(""); const [search, setSearch] = useState("");
  const qs = new URLSearchParams({ page: String(page), filter, ...(eventId ? { event: eventId } : {}), ...(search ? { q: search } : {}) });
  const { data, error, loading } = useOps<{ orders: OrderRow[]; hasMore: boolean }>(`orders?${qs}`);
  return <section className="space-y-4" aria-label="Orders">
    <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
      <label className="grid gap-1">Status<select className={control} value={filter} onChange={e => { setFilter(e.target.value); setPage(1); }}>
        {[["all", "All"], ["paid", "Paid & issued"], ["pending", "Awaiting payment"], ["review", "Needs reconciliation"], ["cancelled", "Cancelled/expired/refunded"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label className="grid gap-1">Order number or exact email<input className={control} value={q} maxLength={254} onChange={e => setQ(e.target.value)} /></label>
      <button className={button} type="submit">Search</button>
    </form>
    {loading && <p role="status">Loading orders…</p>}{error && <p role="alert">{error}</p>}
    {data && <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Orders</caption>
      <thead><tr>{["Order", "Event", "Purchaser", "Date", "Tickets", "Amount", "Payment", "Fulfilment", "Warnings"].map(h => <th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead>
      <tbody>{data.orders.map(o => <tr key={o.id}>
        <td className={cell}><Link className="underline" href={`/admin/orders/${o.id}`} prefetch={false}>#{o.orderNumber}</Link></td><td className={cell}>{o.eventName ?? "—"}</td>
        <td className={cell}>{o.purchaserEmail}</td><td className={cell}>{formatDateTime(o.createdAt)}</td><td className={cell}>{o.quantity}</td><td className={cell}>{formatEuro(o.totalCents)}</td>
        <td className={cell}>{o.status}{o.paymentStatus ? ` (${o.paymentStatus})` : ""}{o.cancelled ? " · checkout cancelled" : ""}</td>
        <td className={cell}>{o.ticketsIssued}/{o.quantity} issued · {o.inventoryState}</td>
        <td className={cell}>{o.warnings.length ? <ul>{o.warnings.map(w => <li key={w}>⚠ {WARNING_TEXT[w] ?? w}</li>)}</ul> : "None"}</td></tr>)}</tbody></table>
      {!data.orders.length && <p>No orders match.</p>}
      <nav aria-label="Pagination" className="mt-3 flex gap-3"><button type="button" className={button} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page}</span><button type="button" className={button} disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next</button></nav></div>}
  </section>;
}

export function OrderDetail({ orderId }: { orderId: string }) {
  const { data, error, loading } = useOps<{ order: Json & { warnings: string[] }; items: Json[]; payments: Json[]; holders: Json[] }>(`orders/${orderId}`);
  if (loading) return <p role="status">Loading order…</p>;
  if (error || !data) return <p role="alert">{error}</p>;
  const o = data.order;
  const table = (caption: string, rows: Json[], cols: [string, (r: Json) => string][]) => <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="text-left font-semibold">{caption}</caption>
    <thead><tr>{cols.map(([h]) => <th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([h, f]) => <td key={h} className={cell}>{f(r)}</td>)}</tr>)}</tbody></table></div>;
  return <section className="space-y-5" aria-label="Order detail">
    <h2 className="text-2xl font-semibold">Order #{String(o.orderNumber)}</h2>
    <p>{String(o.eventName ?? "")} · {o.purchaserName ? `${String(o.purchaserName)} · ` : ""}{String(o.purchaserEmail)} · created {formatDateTime(o.createdAt)} · paid {formatDateTime(o.paidAt)}</p>
    <p>Status: <strong>{String(o.status)}</strong> · inventory: {String(o.inventoryState)} · total {formatEuro(Number(o.totalCents))} (subtotal {formatEuro(Number(o.subtotalCents))}, fees {formatEuro(Number(o.feeCents))}, discount {formatEuro(Number(o.discountCents))})</p>
    {o.warnings.length > 0 && <div role="alert" className="rounded-lg border border-amber-500 p-3"><ul>{o.warnings.map(w => <li key={w}>⚠ {WARNING_TEXT[w] ?? w}</li>)}</ul>
      <p className="mt-2 text-sm">Financial history cannot be edited here. Resolve the payment with the provider (refund or confirm capacity), then record the outcome through an approved reconciliation procedure. Marking unpaid orders as paid is intentionally not possible.</p></div>}
    {table("Items (price at time of purchase)", data.items, [["Ticket type", r => String(r.ticketType)], ["Quantity", r => String(r.quantity)], ["Unit price", r => formatEuro(Number(r.unitPriceCents))]])}
    {table("Payments", data.payments, [["Provider", r => String(r.provider)], ["Reference", r => String(r.reference ?? "—")], ["Status", r => String(r.status)], ["Amount", r => formatEuro(Number(r.amountCents))], ["Paid", r => formatDateTime(r.paidAt)]])}
    {table("Ticket holders", data.holders, [["#", r => String(r.sequence)], ["Name", r => String(r.name)], ["Ticket", r => (r.ticketNumber ? `#${r.ticketNumber}` : "Not issued")], ["Status", r => String(r.ticketStatus ?? "—")], ["Claimed", r => (r.claimed ? "Yes" : "No")], ["Checked in", r => (r.checkedIn ? "Yes" : "No")]])}
  </section>;
}

function Participants({ eventId, caps }: { eventId: string; caps: string[] }) {
  const [page, setPage] = useState(1); const [filter, setFilter] = useState("all"); const [q, setQ] = useState(""); const [search, setSearch] = useState("");
  const qs = new URLSearchParams({ page: String(page), filter, ...(search ? { q: search } : {}) });
  const list = useOps<{ participants: Participant[]; hasMore: boolean; summary: Record<string, number>; settings: { requireClaim: boolean; requirePhone: boolean; requireDietaryConfirmation: boolean; version: number } }>(`events/${eventId}/participants?${qs}`);
  const teams = useOps<{ teams: Team[] }>(caps.includes("teams.manage") ? `events/${eventId}/teams` : null);
  const action = useAction();
  const [diet, setDiet] = useState<{ ticketNumber: number; name: string; dietaryRequirements: string }[] | null>(null);
  async function assign(ticketId: string, teamId: string) {
    const ok = await action.run(() => ops(`events/${eventId}/assign`, { ticketId, teamId: teamId || null }), "Team assignment saved.");
    if (ok) { list.reload(); teams.reload(); }
  }
  async function exportCsv() {
    await action.run(async () => {
      const rows: Participant[] = [];
      for (let p = 1; p <= 200; p++) {
        const r = await ops<{ participants: Participant[]; hasMore: boolean }>(`events/${eventId}/participants?page=${p}&filter=all`);
        rows.push(...r.participants); if (!r.hasMore) break;
      }
      const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
      const csv = [["Ticket", "Name", "Ticket type", "Registration complete", "Claimed", "Checked in", "Team"], ...rows.map(r => [r.ticketNumber, r.name, r.ticketType, r.registrationComplete ? "yes" : "no", r.claimed ? "yes" : "no", r.checkedInAt ? "yes" : "no", r.teamName])]
        .map(r => r.map(esc).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a"); a.href = url; a.download = `participants-${eventId.slice(0, 8)}.csv`; a.click(); URL.revokeObjectURL(url);
    }, "Export created (names, ticket numbers, status and teams only — no contact or dietary data).");
  }
  const d = list.data;
  return <section className="space-y-4" aria-label="Participants">
    {d && <dl className="flex flex-wrap gap-6">{[["Participants", d.summary.total], ["Incomplete registration", d.summary.incomplete], ["Not claimed", d.summary.unclaimed], ["Checked in", d.summary.checkedIn], ["Without team", d.summary.unassigned]].map(([l, v]) => <div key={String(l)}><dt className="text-sm text-zinc-300">{l}</dt><dd className="text-2xl font-semibold">{String(v)}</dd></div>)}</dl>}
    <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
      <label className="grid gap-1">Show<select className={control} value={filter} onChange={e => { setFilter(e.target.value); setPage(1); }}>
        {[["all", "Everyone"], ["incomplete", "Incomplete registration"], ["unclaimed", "Not claimed"], ["not_checked_in", "Not checked in"], ["checked_in", "Checked in"], ["unassigned", "Without team"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label className="grid gap-1">Ticket number or name<input className={control} value={q} maxLength={120} onChange={e => setQ(e.target.value)} /></label>
      <button className={button} type="submit">Search</button>
      <button className={button} type="button" disabled={action.pending} onClick={exportCsv}>Export participant list (CSV)</button>
      {caps.includes("dietary.read") && <button className={button} type="button" disabled={action.pending} onClick={() => action.run(async () => setDiet((await ops<{ entries: { ticketNumber: number; name: string; dietaryRequirements: string }[] }>(`events/${eventId}/dietary`)).entries))}>Show dietary requirements (restricted, logged)</button>}
    </form>
    <Status text={action.message} />
    {diet && <div className="rounded-lg border border-zinc-500 p-3"><h3 className="font-semibold">Dietary requirements — for catering only</h3>{diet.length ? <ul>{diet.map(x => <li key={x.ticketNumber}>#{x.ticketNumber} {x.name}: {x.dietaryRequirements}</li>)}</ul> : <p>No dietary requirements recorded.</p>}<button className={button} type="button" onClick={() => setDiet(null)}>Hide</button></div>}
    {list.loading && <p role="status">Loading participants…</p>}{list.error && <p role="alert">{list.error}</p>}
    {d && <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Participants</caption>
      <thead><tr>{["Ticket", "Name", "Type", "Registration", "Claimed", "Check-in", "Team"].map(h => <th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead>
      <tbody>{d.participants.map(p => <tr key={p.ticketId}><td className={cell}>#{p.ticketNumber}<button type="button" className="ml-2 underline" disabled={action.pending} onClick={async () => { const r = await action.run(() => ops<{ token: string }>(`tickets/${p.ticketId}/link`, {})); if (r) { const url = `${window.location.origin}/ticket#t=${r.token}`; try { await navigator.clipboard.writeText(url); action.run(async () => r, "Personal ticket link copied. Share it only with this player — a new link disables the previous one."); } catch { window.prompt("Personal ticket link (share only with this player):", url); } } }}>Personal link</button></td><td className={cell}>{p.name ?? "Not provided"}</td><td className={cell}>{p.ticketType}</td>
        <td className={cell}>{p.registrationComplete ? "✓ Complete" : "✕ Incomplete"}</td><td className={cell}>{p.claimed ? "Yes" : "No"}</td>
        <td className={cell}>{p.checkedInAt ? `✓ ${formatTime(p.checkedInAt)}` : "Not yet"}</td>
        <td className={cell}>{teams.data ? <label><span className="sr-only">Team for ticket {p.ticketNumber}</span><select className={control} disabled={action.pending} value={p.teamId ?? ""} onChange={e => assign(p.ticketId, e.target.value)}><option value="">No team</option>{teams.data.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label> : <Swatch colour={p.teamColour} label={p.teamName} />}</td></tr>)}</tbody></table>
      {!d.participants.length && <p>No participants match.</p>}
      <nav aria-label="Pagination" className="mt-3 flex gap-3"><button type="button" className={button} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page}</span><button type="button" className={button} disabled={!d.hasMore} onClick={() => setPage(page + 1)}>Next</button></nav></div>}
    {d && caps.includes("events.manage") && <RegistrationSettings key={d.settings.version} eventId={eventId} settings={d.settings} onSaved={list.reload} />}
  </section>;
}

function RegistrationSettings({ eventId, settings, onSaved }: { eventId: string; settings: { requireClaim: boolean; requirePhone: boolean; requireDietaryConfirmation: boolean; version: number }; onSaved: () => void }) {
  const [s, setS] = useState(settings); const action = useAction();
  const labels: [keyof typeof s, string][] = [["requireClaim", "Ticket must be claimed by the participant"], ["requirePhone", "Phone number required (emergency contact)"], ["requireDietaryConfirmation", "Participant must confirm dietary requirements (catering events)"]];
  return <form className="space-y-2 rounded-lg border border-zinc-700 p-4" onSubmit={async e => { e.preventDefault(); if (await action.run(() => ops(`events/${eventId}/settings`, { expectedVersion: settings.version, settings: { requireClaim: s.requireClaim, requirePhone: s.requirePhone, requireDietaryConfirmation: s.requireDietaryConfirmation } }), "Registration requirements saved.")) onSaved(); }}>
    <h3 className="font-semibold">Registration requirements</h3><p className="text-sm text-zinc-300">Name is always required. Only ask for what this event needs.</p>
    {labels.map(([k, l]) => <label key={k} className="flex items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={Boolean(s[k])} onChange={e => setS({ ...s, [k]: e.target.checked })} />{l}</label>)}
    <button className={button} type="submit" disabled={action.pending}>Save requirements</button><Status text={action.message} /></form>;
}

type CheckinResult = { result: string; ticket?: { ticketId: string; ticketNumber: number; name: string | null; ticketType: string; status: string; checkedInAt: string | null; team: string | null }; eventStatus?: string };
const RESULT_UI: Record<string, { icon: string; text: string; tone: string }> = {
  checked_in: { icon: "✓", text: "Checked in", tone: "border-emerald-500" }, already_checked_in: { icon: "⚠", text: "Already checked in", tone: "border-amber-500" },
  not_found: { icon: "✕", text: "Ticket not found", tone: "border-red-500" }, wrong_event: { icon: "✕", text: "Ticket belongs to another event", tone: "border-red-500" },
  not_valid: { icon: "✕", text: "Ticket is not valid (cancelled or refunded)", tone: "border-red-500" }, event_not_active: { icon: "✕", text: "Event is not active for check-in", tone: "border-red-500" },
};
function Checkin({ eventId, caps }: { eventId: string; caps: string[] }) {
  const [reference, setReference] = useState(""); const [result, setResult] = useState<CheckinResult | null>(null); const [reason, setReason] = useState("");
  const action = useAction(); const input = useRef<HTMLInputElement>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await action.run(() => ops<CheckinResult>(`events/${eventId}/checkin`, { reference: reference.trim() }));
    if (r) setResult(r);
    setReference(""); input.current?.focus();
  }
  const ui = result ? RESULT_UI[result.result] ?? RESULT_UI.not_found : null;
  return <section className="space-y-4" aria-label="Check-in">
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3"><label className="grid gap-1 text-lg">Scan QR code or type ticket number
      <input ref={input} autoFocus autoComplete="off" inputMode="text" className={`${control} min-w-72 text-xl`} value={reference} maxLength={64} onChange={e => setReference(e.target.value)} /></label>
      <button className={primary} type="submit" disabled={action.pending || !reference.trim()}>Check in</button></form>
    <p className="text-sm text-zinc-300">Works with handheld QR scanners (keyboard input) and manual entry. Every check-in is recorded server-side; offline check-in is not supported.</p>
    {action.message && <p role="alert">{action.message}</p>}
    {result && ui && <div role="status" aria-live="assertive" className={`rounded-xl border-4 p-5 ${ui.tone}`}>
      <p className="text-3xl font-bold"><span aria-hidden="true">{ui.icon} </span>{ui.text}</p>
      {result.ticket && <p className="mt-2 text-xl">#{result.ticket.ticketNumber} · {result.ticket.name ?? "Name not provided"} · {result.ticket.ticketType}{result.ticket.team ? ` · Team ${result.ticket.team}` : ""}</p>}
      {result.ticket?.checkedInAt && <p>Checked in at {formatTime(result.ticket.checkedInAt)}</p>}
      {result.ticket && result.ticket.status === "checked_in" && caps.includes("checkin.correct") && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={async e => { e.preventDefault(); const r = await action.run(() => ops<{ ticket: CheckinResult["ticket"] }>(`tickets/${result.ticket!.ticketId}/checkin-undo`, { reason }), "Check-in reverted and recorded."); if (r) { setResult(null); setReason(""); } }}>
        <label className="grid gap-1">Reason to undo this check-in<input className={control} value={reason} minLength={3} maxLength={300} onChange={e => setReason(e.target.value)} /></label><button className={button} type="submit" disabled={action.pending || reason.trim().length < 3}>Undo check-in</button></form>}
    </div>}
  </section>;
}

function Teams({ eventId, caps }: { eventId: string; caps: string[] }) {
  const { data, error, reload } = useOps<{ teams: Team[]; colours: Colour[]; unassigned: number }>(`events/${eventId}/teams`);
  const action = useAction(); const [name, setName] = useState(""); const [colour, setColour] = useState("");
  const [preview, setPreview] = useState<{ unassigned: number; resultingSizes: { teamId: string; size: number }[] } | null>(null);
  const manage = caps.includes("teams.manage");
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading teams…</p>;
  return <section className="space-y-5" aria-label="Teams">
    <ul className="grid gap-3 sm:grid-cols-2">{data.teams.map(t => <li key={t.id} className="flex items-center justify-between rounded-lg border border-zinc-700 p-3"><Swatch colour={t.colour} label={`${t.name}${t.colourName ? ` (${t.colourName})` : ""}`} /><span>{t.size} participants</span>
      {manage && t.size === 0 && <button className={button} type="button" disabled={action.pending} onClick={async () => { if (await action.run(() => ops(`events/${eventId}/teams/${t.id}/delete`, {}), "Team removed.")) reload(); }}>Remove empty team</button>}</li>)}</ul>
    {!data.teams.length && <p>No teams yet.</p>}
    <p><strong>{data.unassigned}</strong> participants without a team. Assign individually on the Participants tab.</p>
    {manage && <form className="flex flex-wrap items-end gap-3" onSubmit={async e => { e.preventDefault(); if (await action.run(() => ops(`events/${eventId}/teams`, { name, colourId: colour || null }), "Team created.")) { setName(""); reload(); } }}>
      <label className="grid gap-1">Team name<input className={control} required maxLength={60} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="grid gap-1">Colour<select className={control} value={colour} onChange={e => setColour(e.target.value)}><option value="">No colour</option>{data.colours.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <button className={button} type="submit" disabled={action.pending}>Create team</button></form>}
    {manage && data.teams.length > 0 && data.unassigned > 0 && <div className="space-y-2 rounded-lg border border-zinc-700 p-4"><h3 className="font-semibold">Distribute unassigned participants</h3>
      <p className="text-sm text-zinc-300">Fills the smallest teams first. Existing assignments are never changed. Review the preview before confirming.</p>
      <button className={button} type="button" disabled={action.pending} onClick={async () => setPreview(await action.run(() => ops(`events/${eventId}/distribute`, { apply: false }))) }>Preview distribution</button>
      {preview && <><ul>{preview.resultingSizes.map(r => <li key={r.teamId}>{data.teams.find(t => t.id === r.teamId)?.name}: {r.size} after distribution</li>)}</ul>
        <button className={primary} type="button" disabled={action.pending} onClick={async () => { if (await action.run(() => ops(`events/${eventId}/distribute`, { apply: true, expectedUnassigned: preview.unassigned }), `Assigned ${preview.unassigned} participants.`)) { setPreview(null); reload(); } }}>Confirm: assign {preview.unassigned} participants</button></>}
    </div>}
    <Status text={action.message} />
  </section>;
}

function Schedule({ eventId, caps }: { eventId: string; caps: string[] }) {
  const sched = useOps<{ entries: Entry[]; conflicts: { a: string; b: string; kind: string }[] }>(`events/${eventId}/schedule`);
  const teams = useOps<{ teams: Team[] }>(caps.includes("participants.read") ? `events/${eventId}/teams` : null);
  const games = useOps<{ games: Game[] }>(`events/${eventId}/games`);
  const [editing, setEditing] = useState<Entry | "new" | null>(null);
  const manage = caps.includes("schedule.manage");
  const action = useAction();
  if (sched.error) return <p role="alert">{sched.error}</p>;
  if (!sched.data) return <p role="status">Loading schedule…</p>;
  const conflictsFor = (id: string) => sched.data!.conflicts.filter(c => c.a === id || c.b === id);
  const byDay = new Map<string, Entry[]>();
  for (const e of sched.data.entries) { const d = formatDay(e.startsAt); byDay.set(d, [...(byDay.get(d) ?? []), e]); }
  const teamName = (id: string) => teams.data?.teams.find(t => t.id === id)?.name ?? "Team";
  return <section className="space-y-5" aria-label="Schedule">
    {[...byDay].map(([day, entries]) => <div key={day}><h3 className="text-lg font-semibold capitalize">{day}</h3><ul className="divide-y divide-zinc-700">{entries.map(e => <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div><p className="font-semibold">{formatTime(e.startsAt)}–{formatTime(e.endsAt)} · {e.title} {e.published ? <span className="text-sm">(published)</span> : <span className="text-sm text-amber-300">(draft — not public)</span>}</p>
        <p className="text-sm text-zinc-300">{e.location ?? "No location"} · {e.teamIds.length ? e.teamIds.map(teamName).join(", ") : "Everyone"}{e.gameId ? ` · ${games.data?.games.find(g => g.id === e.gameId)?.name ?? "Game"}` : ""}</p>
        {e.notes && <p className="text-sm">Private note: {e.notes}</p>}
        {conflictsFor(e.id).map((c, i) => <p key={i} role="note" className="text-sm text-amber-300">⚠ Overlaps another activity for the same {c.kind === "team" ? "team" : "location"}.</p>)}</div>
      {manage && <div className="flex gap-2"><button className={button} type="button" onClick={() => setEditing(e)}>Edit</button><button className={button} type="button" disabled={action.pending} onClick={async () => { if (window.confirm(`Delete “${e.title}”?`) && await action.run(() => ops(`events/${eventId}/schedule/${e.id}/delete`, {}), "Entry deleted.")) sched.reload(); }}>Delete</button></div>}
    </li>)}</ul></div>)}
    {!sched.data.entries.length && <p>No schedule entries yet.</p>}
    {manage && editing === null && <button className={button} type="button" onClick={() => setEditing("new")}>Add schedule entry</button>}
    {manage && editing !== null && <ScheduleForm key={editing === "new" ? "new" : editing.id} eventId={eventId} entry={editing === "new" ? null : editing} teams={teams.data?.teams ?? []} games={(games.data?.games ?? []).filter(g => g.linked)} onDone={saved => { setEditing(null); if (saved) sched.reload(); }} />}
    <Status text={action.message} />
    {games.data && <GamesManager eventId={eventId} games={games.data.games} caps={caps} onChange={games.reload} />}
  </section>;
}

function ScheduleForm({ eventId, entry, teams, games, onDone }: { eventId: string; entry: Entry | null; teams: Team[]; games: Game[]; onDone: (saved: boolean) => void }) {
  const [f, setF] = useState({ title: entry?.title ?? "", description: entry?.description ?? "", start: entry ? isoToAmsterdamLocal(entry.startsAt) : "", end: entry ? isoToAmsterdamLocal(entry.endsAt) : "",
    location: entry?.location ?? "", gameId: entry?.gameId ?? "", teamIds: entry?.teamIds ?? [], published: entry?.published ?? false, notes: entry?.notes ?? "" });
  const action = useAction(); const [warning, setWarning] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault(); setWarning("");
    const startsAt = amsterdamLocalToIso(f.start), endsAt = amsterdamLocalToIso(f.end);
    if (!startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) { setWarning("End time must be after the start time."); return; }
    const r = await action.run(() => ops<{ conflicts: unknown[] }>(`events/${eventId}/schedule`, { entryId: entry?.id ?? null, entry: { title: f.title, description: f.description || null, startsAt, endsAt,
      location: f.location || null, gameId: f.gameId || null, teamIds: f.teamIds, published: f.published, notes: f.notes || null } }));
    if (r) { if (r.conflicts.length) window.alert("Saved. Note: this activity overlaps another activity for the same team or location. The schedule was not changed automatically."); onDone(true); }
  }
  return <form onSubmit={save} className="grid gap-3 rounded-lg border border-zinc-600 p-4 sm:grid-cols-2">
    <h3 className="font-semibold sm:col-span-2">{entry ? "Edit schedule entry" : "New schedule entry"} (times in Europe/Amsterdam)</h3>
    <label className="grid gap-1">Activity<input className={control} required maxLength={120} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></label>
    <label className="grid gap-1">Location / playing area<input className={control} maxLength={120} value={f.location} onChange={e => setF({ ...f, location: e.target.value })} /></label>
    <label className="grid gap-1">Start<input type="datetime-local" className={control} required value={f.start} onChange={e => setF({ ...f, start: e.target.value })} /></label>
    <label className="grid gap-1">End<input type="datetime-local" className={control} required value={f.end} onChange={e => setF({ ...f, end: e.target.value })} /></label>
    <label className="grid gap-1 sm:col-span-2">Public description<textarea className={control} maxLength={1000} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
    <label className="grid gap-1">Game<select className={control} value={f.gameId} onChange={e => setF({ ...f, gameId: e.target.value })}><option value="">No game</option>{games.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
    <fieldset className="grid gap-1"><legend>Teams (none = everyone)</legend>{teams.map(t => <label key={t.id} className="flex items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={f.teamIds.includes(t.id)} onChange={e => setF({ ...f, teamIds: e.target.checked ? [...f.teamIds, t.id] : f.teamIds.filter(x => x !== t.id) })} />{t.name}</label>)}</fieldset>
    <label className="grid gap-1 sm:col-span-2">Private operational note (staff only)<textarea className={control} maxLength={2000} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
    <label className="flex items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={f.published} onChange={e => setF({ ...f, published: e.target.checked })} />Published (visible to visitors and participants)</label>
    <div className="flex gap-2 sm:col-span-2"><button className={primary} type="submit" disabled={action.pending}>Save entry</button><button className={button} type="button" onClick={() => onDone(false)}>Cancel</button></div>
    {(warning || action.message) && <p role="alert" className="sm:col-span-2">{warning || action.message}</p>}
  </form>;
}

function GamesManager({ eventId, games, caps, onChange }: { eventId: string; games: Game[]; caps: string[]; onChange: () => void }) {
  const action = useAction(); const [name, setName] = useState(""); const [description, setDescription] = useState(""); const [duration, setDuration] = useState("");
  return <div className="space-y-3 border-t border-zinc-700 pt-5"><h3 className="text-lg font-semibold">Games for this event</h3>
    <ul className="divide-y divide-zinc-700">{games.map(g => <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{g.name}{g.durationMinutes ? ` · ${g.durationMinutes} min` : ""}{g.shortDescription ? ` — ${g.shortDescription}` : ""}</span>
      {caps.includes("schedule.manage") && <button className={button} type="button" disabled={action.pending} onClick={async () => { if (await action.run(() => ops(`events/${eventId}/games`, { gameId: g.id, linked: !g.linked }), g.linked ? "Game removed from event." : "Game added to event.")) onChange(); }}>{g.linked ? "Remove from event" : "Add to event"}</button>}</li>)}</ul>
    {!games.length && <p>No games defined yet.</p>}
    {caps.includes("events.manage") && <form className="flex flex-wrap items-end gap-3" onSubmit={async e => { e.preventDefault(); if (await action.run(() => ops("games", { game: { name, shortDescription: description || null, durationMinutes: duration ? Number(duration) : null } }), "Game created.")) { setName(""); setDescription(""); setDuration(""); onChange(); } }}>
      <label className="grid gap-1">New game<input className={control} required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="grid gap-1">Short description<input className={control} maxLength={300} value={description} onChange={e => setDescription(e.target.value)} /></label>
      <label className="grid gap-1">Duration (minutes)<input className={control} inputMode="numeric" pattern="[1-9][0-9]{0,2}" value={duration} onChange={e => setDuration(e.target.value)} /></label>
      <button className={button} type="submit" disabled={action.pending}>Create game</button></form>}
    <Status text={action.message} /></div>;
}

function Waitlist({ eventId, caps }: { eventId: string; caps: string[] }) {
  const { data, error, reload } = useOps<{ entries: { id: string; name: string; email: string; ticketType: string | null; status: string; note: string | null; createdAt: string }[] }>(`events/${eventId}/waitlist`);
  const action = useAction();
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading waitlist…</p>;
  return <section className="space-y-3" aria-label="Waitlist"><p className="text-sm text-zinc-300">No automatic emails are sent and no tickets are promised. Contact people manually and record the outcome here.</p>
    <ul className="divide-y divide-zinc-700">{data.entries.map(w => <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><span>{w.name} · {w.email}{w.ticketType ? ` · ${w.ticketType}` : ""} · since {formatDateTime(w.createdAt)}{w.note ? ` · ${w.note}` : ""}</span>
      {caps.includes("waitlist.manage") ? <label><span className="sr-only">Status for {w.name}</span><select className={control} value={w.status} disabled={action.pending} onChange={async e => { const status = e.target.value; if (await action.run(() => ops(`waitlist/${w.id}`, { status, note: w.note }), "Waitlist status saved.")) reload(); }}>{["waiting", "contacted", "converted", "withdrawn"].map(s => <option key={s} value={s}>{s}</option>)}</select></label> : <span>{w.status}</span>}</li>)}</ul>
    {!data.entries.length && <p>Nobody is on the waitlist.</p>}<Status text={action.message} /></section>;
}

function Audit({ eventId }: { eventId: string }) {
  const [page, setPage] = useState(1);
  const { data, error } = useOps<{ entries: { at: string; action: string; entity: string; actor: string; details: Json }[]; hasMore: boolean }>(`audit?event=${eventId}&page=${page}`);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading history…</p>;
  return <section aria-label="History" className="space-y-3"><ul className="divide-y divide-zinc-700">{data.entries.map((a, i) => <li key={i} className="py-2 text-sm"><strong>{formatDateTime(a.at)}</strong> · {a.actor} · {a.action} <code className="break-all text-zinc-300">{JSON.stringify(a.details)}</code></li>)}</ul>
    {!data.entries.length && <p>No recorded changes yet.</p>}
    <nav aria-label="Pagination" className="flex gap-3"><button type="button" className={button} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button type="button" className={button} disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next</button></nav></section>;
}

// ===================================================================================== NOD-19
function TeamPlanner({ eventId }: { eventId: string }) {
  const teams = useOps<{ teams: Team[]; unassigned: number }>(`events/${eventId}/teams`);
  const people = useOps<{ participants: Participant[] }>(`events/${eventId}/participants?page=1&filter=all`);
  const action = useAction(); const [count, setCount] = useState(4);
  const reload = () => { teams.reload(); people.reload(); };
  if (teams.error) return <p role="alert">{teams.error}</p>;
  if (!teams.data || !people.data) return <p role="status">Loading team planner…</p>;
  const members = (id: string) => people.data!.participants.filter(p => p.teamId === id);
  const proposals = people.data.participants.filter(p => p.teamId && !p.teamConfirmed).length;
  return <section className="space-y-5" aria-label="Team planner">
    {teams.data.teams.length === 0 && <form className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-700 p-4" onSubmit={async e => { e.preventDefault(); if (await action.run(() => ops(`events/${eventId}/teams/setup`, { count }), "Teams created.")) reload(); }}>
      <label className="grid gap-1">Number of teams<select className={control} value={count} onChange={e => setCount(Number(e.target.value))}>{[2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      <button className={primary} type="submit" disabled={action.pending}>Create teams (Red, Yellow, Blue, Green…)</button></form>}
    <div className="flex flex-wrap gap-2">
      <button className={primary} type="button" disabled={action.pending || !teams.data.teams.length} onClick={async () => { const r = await action.run(() => ops<{ unassigned: number }>(`events/${eventId}/teams/regenerate`, {})); if (r) { action.run(async () => r, `Proposed teams for ${r.unassigned} players. Move anyone you like, then confirm.`); reload(); } }}>{proposals ? "Regenerate proposal" : "Propose balanced teams"}</button>
      <button className={button} type="button" disabled={action.pending || !proposals} onClick={async () => { if (await action.run(() => ops(`events/${eventId}/teams/confirm`, {}), "Teams confirmed — players now see their team colour.")) reload(); }}>Confirm teams ({proposals} proposed)</button>
    </div>
    <p className="text-sm text-zinc-300">Manual moves (Participants tab) are kept when you regenerate. Players only see their team after you confirm.</p>
    <Status text={action.message} />
    <div className="grid gap-4 sm:grid-cols-2">{teams.data.teams.map(t => <div key={t.id} className="rounded-lg border border-zinc-700 p-3">
      <h3 className="font-semibold"><Swatch colour={t.colour} label={`${t.name} · ${t.size}`} /></h3>
      <ul className="mt-2 text-sm">{members(t.id).map(p => <li key={p.ticketId}>{p.name ?? `Ticket #${p.ticketNumber}`}{p.teamConfirmed ? "" : " (proposed)"}</li>)}</ul></div>)}</div>
    <p>{teams.data.unassigned} without a team.</p>
  </section>;
}

type Finance = { eventName: string; summary: Record<string, number | boolean>; expenses: { id: string; description: string; date: string; amountCents: number; category: string; estimate: boolean }[];
  orders: { orderNumber: number; date: string; status: string; state: string; totalCents: number; feeCents: number }[] };
function FinanceTab({ eventId }: { eventId: string }) {
  const { data, error, reload } = useOps<Finance>(`events/${eventId}/finance`);
  const action = useAction();
  const [x, setX] = useState({ description: "", date: new Date().toISOString().slice(0, 10), amount: "", category: "venue", estimate: false });
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading finances…</p>;
  const s = data.summary; const eur = (k: string) => formatEuro(Number(s[k]));
  function csv() {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
    const money = (c: number) => (c / 100).toFixed(2);
    const rows = [["Type", "Date", "Reference", "Description/status", "Category", "Amount EUR", "Provider fee EUR", "Estimate"],
      ...data!.orders.map(o => ["ticket sale", o.date.slice(0, 10), `order ${o.orderNumber}`, o.status, "tickets", money(o.totalCents), money(o.feeCents), "no"]),
      ...data!.expenses.map(e => ["expense", e.date, "", e.description, e.category, `-${money(e.amountCents)}`, "", e.estimate ? "yes" : "no"])];
    const url = URL.createObjectURL(new Blob([rows.map(r => r.map(esc).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `nod-finance-${eventId.slice(0, 8)}.csv`; a.click(); URL.revokeObjectURL(url);
  }
  return <section className="space-y-5" aria-label="Finance">
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[["Tickets sold", String(s.ticketsSold)], ["Gross confirmed", eur("grossConfirmedCents")], ["Outstanding (unpaid holds)", eur("outstandingCents")],
      ["Refunded", eur("refundedCents")], ["Provider fees", eur("providerFeesCents")], ["Net received", eur("netReceivedCents")], ["Expenses", eur("expensesCents")],
      [s.isEstimate ? "Result (estimate)" : "Result", eur("resultCents")]].map(([l, v]) => <div key={l} className="rounded-lg border border-zinc-700 p-3"><dt className="text-sm text-zinc-300">{l}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}</dl>
    {Number(s.reviewCents) > 0 && <p role="alert">⚠ {eur("reviewCents")} was paid but could not be turned into tickets — see Tickets &amp; orders → Needs reconciliation.</p>}
    {s.isEstimate === true && <p className="text-sm text-zinc-300">Includes estimates (estimated expenses or unpaid holds). Confirmed figures are the gross, refunds, fees and non-estimate expenses.</p>}
    <button className={button} type="button" onClick={csv}>Download CSV for bookkeeping</button>
    <h3 className="text-lg font-semibold">Expenses</h3>
    <ul className="divide-y divide-zinc-700">{data.expenses.map(e => <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{e.date} · {e.description} · {e.category}{e.estimate ? " (estimate)" : ""}</span>
      <span className="flex items-center gap-2">{formatEuro(e.amountCents)}<button className={button} type="button" disabled={action.pending} onClick={async () => { if (window.confirm(`Delete “${e.description}”?`) && await action.run(() => ops(`events/${eventId}/expenses/${e.id}/delete`, {}), "Expense deleted.")) reload(); }}>Delete</button></span></li>)}</ul>
    <form className="grid gap-3 sm:grid-cols-5" onSubmit={async e => { e.preventDefault(); const cents = /^\d+([.,]\d{1,2})?$/.test(x.amount.trim()) ? Math.round(Number(x.amount.trim().replace(",", ".")) * 100) : NaN;
      if (!Number.isSafeInteger(cents)) { action.run(async () => null, "Enter an amount like 250 or 249.95."); return; }
      if (await action.run(() => ops(`events/${eventId}/expenses`, { expense: { description: x.description, date: x.date, amountCents: cents, category: x.category, estimate: x.estimate } }), "Expense saved.")) { setX({ ...x, description: "", amount: "" }); reload(); } }}>
      <label className="grid gap-1 sm:col-span-2">Description<input className={control} required maxLength={200} value={x.description} onChange={e => setX({ ...x, description: e.target.value })} /></label>
      <label className="grid gap-1">Date<input type="date" className={control} required value={x.date} onChange={e => setX({ ...x, date: e.target.value })} /></label>
      <label className="grid gap-1">Amount (EUR)<input className={control} inputMode="decimal" required value={x.amount} onChange={e => setX({ ...x, amount: e.target.value })} /></label>
      <label className="grid gap-1">Category<select className={control} value={x.category} onChange={e => setX({ ...x, category: e.target.value })}>{["venue", "materials", "food", "prizes", "other"].map(c => <option key={c} value={c}>{c}</option>)}</select></label>
      <label className="flex items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={x.estimate} onChange={e => setX({ ...x, estimate: e.target.checked })} />Estimate (not yet paid)</label>
      <button className={primary} type="submit" disabled={action.pending}>Add expense</button></form>
    <Status text={action.message} />
  </section>;
}

function EventActions({ eventId }: { eventId: string }) {
  const router = useRouter();
  const action = useAction();
  const [d, setD] = useState({ name: "", slug: "", start: "", end: "" });
  const [n, setN] = useState({ kind: "event_update", message: "" });
  return <section className="grid gap-4 border-t border-zinc-700 pt-5 lg:grid-cols-2" aria-label="Event actions">
    <form className="grid gap-2 rounded-lg border border-zinc-700 p-4" onSubmit={async e => { e.preventDefault();
      const startsAt = amsterdamLocalToIso(d.start), endsAt = d.end ? amsterdamLocalToIso(d.end) : null;
      if (!startsAt) { action.run(async () => null, "Choose the new start date and time."); return; }
      const r = await action.run(() => ops<{ eventId: string }>(`events/${eventId}/duplicate`, { name: d.name, slug: d.slug, startsAt, endsAt }));
      if (r) router.push(`/admin/events/${r.eventId}`); }}>
      <h3 className="font-semibold">Duplicate this event</h3>
      <p className="text-sm text-zinc-300">Copies description, venue, artwork, capacity, tickets &amp; prices, teams, games, programme and registration settings as a <strong>draft</strong>. No orders, tickets, participants, check-ins, waitlist or history. Programme times move with the new date; ticket sale windows are cleared so you review them before publishing.</p>
      <label className="grid gap-1">New name<input className={control} required maxLength={160} value={d.name} onChange={e => setD({ ...d, name: e.target.value, slug: e.target.value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 160) })} /></label>
      <label className="grid gap-1">Web address (slug)<input className={control} required pattern="[a-z0-9]+(-[a-z0-9]+)*" value={d.slug} onChange={e => setD({ ...d, slug: e.target.value })} /></label>
      <label className="grid gap-1">New start (Amsterdam time)<input type="datetime-local" className={control} required value={d.start} onChange={e => setD({ ...d, start: e.target.value })} /></label>
      <label className="grid gap-1">New end (optional)<input type="datetime-local" className={control} value={d.end} onChange={e => setD({ ...d, end: e.target.value })} /></label>
      <button className={button} type="submit" disabled={action.pending}>Create draft copy</button></form>
    <form className="grid gap-2 rounded-lg border border-zinc-700 p-4" onSubmit={async e => { e.preventDefault(); if (n.kind === "event_cancelled" && !window.confirm("Send the cancellation message to all ticket buyers?")) return;
      if (await action.run(() => ops<{ queued: number }>(`events/${eventId}/notify`, n), "Message queued for the daily mail run. While email delivery is off it waits safely; outdated messages are dropped automatically.")) setN({ ...n, message: "" }); }}>
      <h3 className="font-semibold">Message ticket buyers</h3>
      <label className="grid gap-1">Type<select className={control} value={n.kind} onChange={e => setN({ ...n, kind: e.target.value })}><option value="event_update">Event / programme update</option><option value="event_cancelled">Cancellation (event must be cancelled first)</option></select></label>
      <label className="grid gap-1">Message<textarea className={control} required maxLength={2000} value={n.message} onChange={e => setN({ ...n, message: e.target.value })} /></label>
      <button className={button} type="submit" disabled={action.pending}>Queue message</button></form>
    <div className="grid gap-2 rounded-lg border border-zinc-700 p-4 lg:col-span-2">
      <h3 className="font-semibold">Archive</h3>
      <p className="text-sm text-zinc-300">Finished and cancelled events stay on the public Events page, labelled. Archive one to hide it from the website; nothing is deleted and you can restore it at any time.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" disabled={action.pending} onClick={() => action.run(() => ops(`events/${eventId}/archive`, { archived: true }), "Archived: hidden from the public website.")}>Archive (hide from website)</button>
        <button className={button} type="button" disabled={action.pending} onClick={() => action.run(() => ops(`events/${eventId}/archive`, { archived: false }), "Restored: visible on the public website again.")}>Restore to website</button>
      </div>
      <p className="text-sm text-zinc-400">Only finished or cancelled events can be archived.</p>
    </div>
    <div className="lg:col-span-2"><Status text={action.message} /></div>
  </section>;
}

type Overview = { events: { id: string; name: string; status: string; startsAt: string; capacity: number | null; sold: number; held: number; participants: number; incompleteRegistrations: number; withoutTeam: number; unpublishedProgramme: number; paymentsNeedingAttention: number; ticketTypes: number }[]; paymentsNeedingAttention: number; emailsWaiting?: number };
export function OrganiserHome() {
  const { data, error } = useOps<Overview>("overview");
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading overview…</p>;
  const [next, ...later] = data.events;
  const todo = (e: Overview["events"][number]) => [
    e.status === "draft" && "Still a draft — publish when ready", e.ticketTypes === 0 && "No ticket categories yet",
    e.incompleteRegistrations > 0 && `${e.incompleteRegistrations} incomplete registrations`, e.withoutTeam > 0 && `${e.withoutTeam} players without a confirmed team`,
    e.unpublishedProgramme > 0 && `${e.unpublishedProgramme} unpublished programme items`, e.paymentsNeedingAttention > 0 && `${e.paymentsNeedingAttention} payments need attention`].filter(Boolean) as string[];
  const card = (e: Overview["events"][number], big = false) => <article key={e.id} className={`space-y-3 rounded-xl border border-zinc-700 p-4 ${big ? "sm:p-6" : ""}`}>
    <h2 className={big ? "text-2xl font-bold" : "text-lg font-semibold"}>{e.name}</h2>
    <p className="text-zinc-300">{formatDateTime(e.startsAt)} · {e.status}</p>
    <p>{e.sold} tickets sold{e.capacity ? ` · ${Math.max(e.capacity - e.sold - e.held, 0)} left of ${e.capacity}` : ""}{e.held ? ` · ${e.held} in checkout` : ""}</p>
    {todo(e).length ? <ul className="list-disc pl-5">{todo(e).map(t => <li key={t}>{t}</li>)}</ul> : <p>✓ Nothing to do right now.</p>}
    <div className="flex flex-wrap gap-2"><Link className={primary} href={`/admin/events/${e.id}/ops/participants`} prefetch={false}>Players</Link><Link className={button} href={`/admin/events/${e.id}/ops/teams`} prefetch={false}>Teams</Link>
      <Link className={button} href={`/admin/events/${e.id}/ops/checkin`} prefetch={false}>Check-in</Link><Link className={button} href={`/admin/events/${e.id}`} prefetch={false}>Edit event</Link></div></article>;
  return <section className="space-y-6" aria-label="Overview">
    {(data.emailsWaiting ?? 0) > 0 && <p role="status" className="rounded-lg border border-zinc-600 p-3">✉ {data.emailsWaiting} participant emails are waiting. They are sent once email delivery is switched on; outdated ones are dropped automatically.</p>}
    {data.paymentsNeedingAttention > 0 && <p role="alert" className="rounded-lg border border-amber-500 p-3">⚠ {data.paymentsNeedingAttention} paid orders need attention (payment received, no tickets). Open the event → Tickets &amp; orders.</p>}
    {next ? card(next, true) : <p>No upcoming events. <Link className="underline" href="/admin/events/new" prefetch={false}>Create one</Link> or duplicate a previous event.</p>}
    {later.length > 0 && <><h2 className="text-xl font-semibold">Coming up</h2><div className="grid gap-4 md:grid-cols-2">{later.map(e => card(e))}</div></>}
  </section>;
}

export default function OpsWorkspace({ eventId, tab, orderId, home }: { eventId?: string; tab?: OpsTab; orderId?: string; home?: boolean }) {
  const caps = useOps<{ capabilities: string[] }>("capabilities");
  const inv = useOps<Inventory>(eventId && caps.data?.capabilities.includes("inventory.read") ? `events/${eventId}/inventory` : null);
  const list = caps.data?.capabilities ?? [];
  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 text-zinc-100 sm:px-6">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm uppercase tracking-widest text-zinc-400">Nerds of Darts · Event operations</p>
      <h1 className="text-3xl font-bold">{home ? "Overview" : orderId ? "Order" : inv.data ? inv.data.eventName : "Orders & finance"}</h1>
      {inv.data && <p className="text-zinc-300">{formatDateTime(inv.data.startsAt)} · status: {inv.data.eventStatus}</p>}</div>
      <nav aria-label="Administration" className="flex flex-wrap gap-2"><Link className={home ? primary : button} href="/admin" prefetch={false}>Overview</Link><Link className={button} href="/admin/events" prefetch={false}>Events</Link><Link className={button} href="/admin/locations" prefetch={false}>Venues</Link><Link className={!home && !eventId ? primary : button} href="/admin/orders" prefetch={false}>Orders &amp; finance</Link><Link className={button} href="/" prefetch={false}>Website</Link>{eventId && <Link className={button} href={`/admin/events/${eventId}`} prefetch={false}>Event details</Link>}</nav></header>
    {caps.loading && <p role="status">Checking access…</p>}
    {caps.error && <div role="alert" className="space-y-2"><p>{caps.error}</p><Link className={button} href="/admin" prefetch={false}>Verify access</Link></div>}
    {eventId && tab && caps.data && <nav aria-label="Event operations" className="flex flex-wrap gap-2 border-b border-zinc-700 pb-3">{OPS_TABS.filter(t => list.includes(TAB_CAPABILITY[t])).map(t =>
      <Link key={t} href={`/admin/events/${eventId}/ops/${t}`} prefetch={false} aria-current={t === tab ? "page" : undefined} className={t === tab ? primary : button}>{TAB_LABELS[t]}</Link>)}</nav>}
    {caps.data && eventId && tab && !list.includes(TAB_CAPABILITY[tab]) && <p role="alert">Your role does not include this section.</p>}
    {caps.data && eventId && tab && list.includes(TAB_CAPABILITY[tab]) && <>
      {tab === "overview" && <><Overview eventId={eventId} /><Orders eventId={eventId} /><EventActions eventId={eventId} /></>}{tab === "finance" && <FinanceTab eventId={eventId} />}
      {tab === "participants" && <Participants eventId={eventId} caps={list} />}{tab === "checkin" && <Checkin eventId={eventId} caps={list} />}
      {tab === "teams" && <><TeamPlanner eventId={eventId} /><details className="rounded-lg border border-zinc-700 p-3"><summary>Add or remove individual teams</summary><Teams eventId={eventId} caps={list} /></details></>}{tab === "schedule" && <Schedule eventId={eventId} caps={list} />}
      {tab === "waitlist" && <Waitlist eventId={eventId} caps={list} />}{tab === "audit" && <Audit eventId={eventId} />}</>}
    {caps.data && home && <OrganiserHome />}
    {caps.data && !home && !eventId && !orderId && (list.includes("orders.read") ? <Orders eventId={null} /> : <p role="alert">Your role does not include orders.</p>)}
    {caps.data && orderId && (list.includes("orders.read") ? <OrderDetail orderId={orderId} /> : <p role="alert">Your role does not include orders.</p>)}
  </main>;
}
