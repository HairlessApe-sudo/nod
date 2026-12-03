"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import AdminAccess from "@/components/admin/AdminAccess";
import type { AdminEvent, AdminLocation, AdminTicketType, AdminRegistration, EventInput, LocationInput, TicketInput } from "@/lib/admin-contract";
import { AdminNav, EventTabs, statusLabel } from "@/components/admin/AdminNav";
import { amsterdamLocalToIso, formatDateTime, isoToAmsterdamLocal } from "@/lib/time";
import { centsToDecimalString, euroInputToCents, formatEuro } from "@/lib/money";

type Data = { success: true; counts?: { upcoming: number; draft: number; published: number; completed: number }; events?: AdminEvent[]; warnings?: string[]; event?: AdminEvent; ticketTypes?: AdminTicketType[]; location?: AdminLocation; ticketType?: AdminTicketType; locations?: AdminLocation[]; registrations?: AdminRegistration[]; page?: number; hasMore?: boolean };
const control = "min-h-11 rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100 disabled:opacity-50";
const button = "visitor-button visitor-button-secondary disabled:opacity-50";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function failure(status: number) {
  if (status === 401) return "Your sign-in has expired. Sign in again via /admin.";
  if (status === 403) return "Forbidden: this account is not an organiser account.";
  if (status === 409) return "Conflict: someone else changed this in the meantime. Your edits are still on screen; reload to see the latest version before saving again.";
  if (status === 400) return "Check the fields. To publish, an event needs a future date, a description, an active venue and at least one active ticket category. Nothing was saved.";
  if (status === 404) return "This record was not found.";
  return "The server is unavailable right now. Nothing was saved — try again in a moment.";
}
class RequestFailure extends Error {
  constructor(status: number) { super(failure(status)); }
}
async function request(path: string, method = "GET", body?: unknown): Promise<Data> {
  try {
    const session = await supabase.auth.getSession();
    const token = session.error ? null : session.data.session?.access_token;
    if (!token) throw new RequestFailure(401);
    const response = await fetch(`/api/admin/${path}`, { method, credentials: "include", cache: "no-store", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new RequestFailure(response.status);
    const data = await response.json().catch(() => null);
    if (!data || data.success !== true) throw new RequestFailure(503);
    return data;
  } catch (error) {
    // Network exceptions and response diagnostics are never user-visible.
    throw error instanceof RequestFailure ? error : new RequestFailure(503);
  }
}
function useRead(path: string | null) {
  const [attempt, setAttempt] = useState(0);
  const key = `${path ?? ""}:${attempt}`;
  const [snapshot, setSnapshot] = useState<{ key: string; data: Data | null; error: string } | null>(null);
  useEffect(() => {
    let live = true;
    if (!path) return;
    request(path).then(data => { if (live) setSnapshot({ key, data, error: "" }); }).catch(error => {
      if (live) setSnapshot({ key, data: null, error: error instanceof RequestFailure ? error.message : failure(503) });
    });
    return () => { live = false; };
  }, [path, key]);
  const current = snapshot?.key === key ? snapshot : null;
  return { data: current?.data ?? null, error: current?.error ?? "", loading: path !== null && !current, refresh: () => setAttempt(n => n + 1) };
}
function Pager({ page, more, disabled, setPage }: { page: number; more: boolean; disabled: boolean; setPage: (page: number) => void }) {
  return <nav aria-label="Pagination" className="flex flex-wrap items-center gap-3"><button type="button" className={button} disabled={disabled || page <= 1} onClick={() => setPage(page - 1)}>Previous page</button><span>Page {page}</span><button type="button" className={button} disabled={disabled || !more || page >= 10000} onClick={() => setPage(page + 1)}>Next page</button></nav>;
}
function EventRows({ events }: { events: AdminEvent[] }) {
  return events.length ? <ul className="divide-y divide-zinc-700">{events.map(event => <li key={event.id} className="flex flex-wrap items-center justify-between gap-3 py-4"><div><h2 className="font-semibold">{event.name}</h2><p className="text-sm text-zinc-300">{statusLabel(event.status)} · {formatDateTime(event.starts_at)} · {event.location_name || "No venue"}</p></div><div className="flex flex-wrap gap-2"><Link className={button} href={`/admin/events/${event.id}`} prefetch={false} aria-label={`Edit ${event.name}`}>Edit</Link><Link className={button} href={`/admin/events/${event.id}/ops/participants`} prefetch={false} aria-label={`Players of ${event.name}`}>Players</Link><Link className={button} href={`/admin/events/${event.id}/ops/checkin`} prefetch={false} aria-label={`Check-in for ${event.name}`}>Check-in</Link>{event.status !== "draft" && <Link className={button} href={`/events/${encodeURIComponent(event.slug)}`} prefetch={false} aria-label={`${event.name} on the website`}>On website</Link>}</div></li>)}</ul> : <p>No events here yet.</p>;
}
type Field = { key: string; label: string; kind?: "textarea" | "bool" | "int" | "date" | "location" | "money"; required?: boolean; max?: number; min?: number; options?: string[]; initial?: string | boolean; hint?: string };
const OPTION_LABELS: Record<string, string> = { draft: "Draft (not visible on the website)", published: "Published (on sale when ticket sales are on)", sold_out: "Sold out", completed: "Finished", cancelled: "Cancelled",
  indoor: "Indoor", outdoor: "Outdoor", competition: "Competition", other: "Other" };
type Draft = Record<string, string | boolean>;
const eventFields: Field[] = [
  { key: "name", label: "Event name", required: true, max: 160 },
  { key: "slug", label: "Web address (e.g. winter-night-2027)", required: true, max: 160, hint: "Lowercase letters, numbers and hyphens. Becomes /events/…" },
  { key: "short_description", label: "Short description", max: 500 },
  { key: "description", label: "Description", kind: "textarea", max: 20000 },
  { key: "starts_at", label: "Starts (Amsterdam time)", kind: "date", required: true },
  { key: "ends_at", label: "Ends (Amsterdam time)", kind: "date" },
  { key: "capacity", label: "Maximum number of players", kind: "int", min: 1, hint: "Leave empty for no limit." },
  { key: "status", label: "Status", options: ["draft", "published", "sold_out", "completed", "cancelled"], initial: "draft", required: true },
  { key: "catering_included", label: "Catering included", kind: "bool" },
  { key: "featured_image_url", label: "Event photo", max: 2048, hint: "A path such as /images/nod/nod-event-photo.jpg or an https:// image address." },
  { key: "location_id", label: "Venue", kind: "location" },
  { key: "event_type", label: "Type of event", options: ["indoor", "outdoor", "competition", "other"] },
  { key: "registration_opens_at", label: "Registration opens (for information only)", kind: "date" },
  { key: "registration_closes_at", label: "Registration closes (for information only)", kind: "date" },
  { key: "organizer_notes", label: "Private organiser notes (never shown publicly)", kind: "textarea", max: 10000 },
];
function initialDraft(fields: Field[], source?: object): Draft {
  const record = Object.fromEntries(Object.entries(source ?? {}));
  return Object.fromEntries(fields.map(field => {
    const value = record[field.key];
    if (field.kind === "bool") return [field.key, value ?? field.initial ?? false];
    if (field.kind === "date") return [field.key, typeof value === "string" ? isoToAmsterdamLocal(value) : ""];
    if (field.kind === "money") return [field.key, Number.isSafeInteger(value) ? centsToDecimalString(value as number) : String(field.initial ?? "")];
    return [field.key, String(value ?? field.initial ?? "")];
  }));
}
function formPayload(fields: Field[], draft: Draft) {
  const payload: Record<string, string | number | boolean | null> = {};
  for (const field of fields) {
    if (field.kind === "bool") { payload[field.key] = draft[field.key] === true; continue; }
    const value = String(draft[field.key]).trim();
    if (!value) { if (field.required) throw new Error(`${field.label} is required.`); payload[field.key] = null; continue; }
    if (field.max && value.length > field.max) throw new Error(`${field.label} is too long (maximum ${field.max}).`);
    if (field.kind === "money") {
      const cents = euroInputToCents(value);
      if (cents === null) throw new Error(`${field.label}: enter an amount in euros, such as 15 or 12.50.`);
      payload[field.key] = cents;
    } else if (field.kind === "int") {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < (field.min ?? 0) || Number(value) > 2147483647) throw new Error(`${field.label} must be a whole number between ${field.min ?? 0} and 2147483647.`);
      payload[field.key] = Number(value);
    } else {
      if (field.options && !field.options.includes(value)) throw new Error(`${field.label} is invalid.`);
      if (field.kind === "location" && !uuid.test(value)) throw new Error("Select a venue.");
      if (field.key === "slug" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw new Error("Web address: use lowercase letters, numbers and single hyphens.");
      if (field.kind === "date") {
        const iso = amsterdamLocalToIso(value);
        if (!iso) throw new Error(`${field.label}: choose a date and time.`);
        payload[field.key] = iso;
      } else payload[field.key] = value;
    }
  }
  return payload;
}
function LocationSelector({ value, onChange, disabled, fieldId }: { value: string; onChange: (value: string) => void; disabled: boolean; fieldId: string }) {
  const [page, setPage] = useState(1);
  const read = useRead(`locations?page=${page}`);
  const options = read.data?.locations ?? [];
  return <div className="space-y-2"><select id={fieldId} name="location_id" className={control + " w-full"} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}><option value="">No venue yet</option>{value && !options.some(location => location.id === value) && <option value={value}>Current venue</option>}{options.map(location => <option key={location.id} value={location.id}>{location.name}{location.active ? "" : " (inactive)"} — {location.address}</option>)}</select><p className="text-sm text-zinc-400">Add or edit venues under Venues. Only active venues can be used for a published event.</p>{read.loading && <p role="status">Loading venues…</p>}{read.error && <p role="alert">{read.error}</p>}{(page > 1 || read.data?.hasMore === true) && <Pager page={page} more={read.data?.hasMore === true} disabled={disabled || read.loading} setPage={setPage} />}</div>;
}
function EventForm({ event }: { event?: AdminEvent }) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => initialDraft(eventFields, event));
  const [baseline, setBaseline] = useState(event);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current || conflict) return;
    lock.current = true; setPending(true); setError(""); setMessage("");
    try {
      const input = formPayload(eventFields, draft) as unknown as EventInput;
      if (!baseline && input.status !== "draft") throw new Error("Save a new event as Draft first, then add ticket categories before publishing.");
      const confirmTransition = Boolean(baseline && input.status !== baseline.status && (baseline.status === "published" || input.status === "completed" || input.status === "cancelled"));
      if (confirmTransition && !window.confirm("Change the event status? Unpublishing, finishing or cancelling affects ticket sales. Finished and cancelled cannot be undone. Continue?")) return;
      const result = await request(baseline ? `events/${baseline.id}` : "events", baseline ? "PATCH" : "POST", { event: input, ...(baseline ? { expectedVersion: baseline.version, confirmTransition } : {}) });
      if (!result.event || !uuid.test(result.event.id) || !Number.isSafeInteger(result.event.version)) throw new Error(failure(503));
      setBaseline(result.event); setMessage("Event saved.");
      if (!baseline) router.push(`/admin/events/${result.event.id}`);
    } catch (error) {
      const text = error instanceof Error ? error.message : failure(503);
      if (text.startsWith("Conflict:")) setConflict(true);
      setError(text);
    } finally { lock.current = false; setPending(false); }
  }
  return (
    <form onSubmit={save} className="space-y-5" aria-label="Event configuration">
      {baseline?.status === "published" && <Link href={`/events/${encodeURIComponent(baseline.slug)}`} className={button} prefetch={false}>Visitor page</Link>}
      <fieldset disabled={pending || conflict} className="space-y-5">
        <legend className="mb-4 text-xl font-semibold">{baseline ? "Event details" : "New event (saved as draft)"}</legend>
        <p id="event-guidance" className="text-sm text-zinc-300">
          All times are Amsterdam time. To publish, an event needs a future date, a description, an active venue and at least one
          active ticket category. Mark an event as Finished only after it has ended. To start from a previous event, open it and use
          “Duplicate this event” on its Tickets &amp; orders tab.
        </p>
        <RecordFields fields={eventFields} draft={draft} prefix="event" disabled={pending || conflict}
          update={(key, value) => setDraft(d => ({ ...d, [key]: value }))} />
      </fieldset>

      {error && <p role="alert">{error}</p>}
      <p role="status" aria-live="polite">{message}</p>
      {conflict && <ReloadVersion />}
      <button type="submit" className="visitor-button disabled:opacity-50" disabled={pending || conflict}>{pending ? "Saving…" : "Save event"}</button>
    </form>
  );
}
const locationFields: Field[] = [
  { key: "name", label: "Venue name", required: true, max: 160 },
  { key: "address", label: "Address", required: true, max: 500 },
  { key: "city", label: "City", max: 120 },
  { key: "postal_code", label: "Postal code", max: 32 },
  { key: "country", label: "Country", max: 80 },
  { key: "description", label: "Notes about the venue (public)", kind: "textarea", max: 2000 },
  { key: "map_url", label: "Map link (https://…)", max: 2048 },
  { key: "active", label: "Venue in use", kind: "bool", initial: true },
];
const ticketFields: Field[] = [
  { key: "name", label: "Ticket name (e.g. Player)", required: true, max: 160 },
  { key: "description", label: "Description", kind: "textarea", max: 2000 },
  { key: "price_cents", label: "Price in euros (e.g. 15 or 12.50)", kind: "money", required: true, initial: "0" },
  { key: "quantity_available", label: "Total number available", kind: "int", hint: "In total, including tickets already sold. Leave empty for no limit (the event maximum still applies)." },
  { key: "sales_start", label: "Sales start (Amsterdam time, optional)", kind: "date" },
  { key: "sales_end", label: "Sales end (Amsterdam time, optional)", kind: "date" },
  { key: "active", label: "Offered for sale", kind: "bool", initial: true },
  { key: "catering_included", label: "Includes catering", kind: "bool" },
];
function ReloadVersion() {
  return <button type="button" className={button} onClick={() => {
    if (window.confirm("Discard unsaved edits and reload the latest server version?")) window.location.reload();
  }}>Reload latest version</button>;
}
function RecordFields({ fields, draft, update, prefix, disabled = false }: {
  fields: Field[]; draft: Draft; update: (key: string, value: string | boolean) => void;
  prefix: string; disabled?: boolean;
}) {
  return <div className="grid gap-5 md:grid-cols-2">{fields.map(field => {
    const id = `${prefix}-${field.key}`;
    return <div key={field.key} className={field.kind === "textarea" ? "md:col-span-2" : ""}>
      <label htmlFor={id} className="mb-2 block text-sm font-medium">{field.label}{field.required ? " *" : ""}</label>
      {field.kind === "location" ? (
        <LocationSelector fieldId={id} value={String(draft[field.key])} disabled={disabled}
          onChange={value => update(field.key, value)} />
      ) : field.options ? (
        <select id={id} name={field.key} className={control + " w-full"} value={String(draft[field.key])}
          onChange={e => update(field.key, e.target.value)}>
          {!field.required && <option value="">Not specified</option>}
          {field.options.map(value => <option key={value} value={value}>{OPTION_LABELS[value] ?? value}</option>)}
        </select>
      ) : field.kind === "textarea" ? (
        <textarea id={id} name={field.key} className={control + " w-full"} rows={4} maxLength={field.max}
          value={String(draft[field.key])} onChange={e => update(field.key, e.target.value)} />
      ) : (
        <input id={id} name={field.key} className={field.kind === "bool" ? "h-6 w-6 accent-white" : control + " w-full"}
          type={field.kind === "bool" ? "checkbox" : field.kind === "date" ? "datetime-local" : "text"} inputMode={field.kind === "int" ? "numeric" : field.kind === "money" ? "decimal" : undefined}
          required={field.required} maxLength={field.kind === "date" ? undefined : field.max}
          aria-describedby={field.hint ? `${id}-hint` : undefined}
          {...(field.kind === "bool" ? { checked: draft[field.key] === true } : { value: String(draft[field.key]) })}
          onChange={e => update(field.key, field.kind === "bool" ? e.target.checked : e.target.value)} />
      )}
      {field.hint && <p id={`${id}-hint`} className="mt-1 text-sm text-zinc-400">{field.hint}</p>}
    </div>;
  })}</div>;
}
function SupportingForm({ kind, record, eventId, onSaved }: { kind: "location" | "ticket"; record?: AdminLocation | AdminTicketType; eventId?: string; onSaved?: (record: AdminLocation | AdminTicketType) => void }) {
  const fields = kind === "location" ? locationFields : ticketFields;
  const [draft, setDraft] = useState(() => initialDraft(fields, record));
  const [baseline, setBaseline] = useState(record);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const prefix = `${kind}-${record?.id ?? "new"}`;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (lock.current || conflict) return;
    lock.current = true; setPending(true); setError(""); setMessage("");
    try {
      const input = formPayload(fields, draft) as unknown as LocationInput | TicketInput;
      if (baseline?.active && !input.active && !window.confirm(`Stop using this ${kind === "ticket" ? "ticket category" : "venue"}? Nothing is deleted. Continue?`)) return;
      const base = kind === "location" ? "locations" : `events/${eventId}/ticket-types`;
      const result = await request(baseline ? `${base}/${baseline.id}` : base, baseline ? "PATCH" : "POST", { [kind === "location" ? "location" : "ticketType"]: input, ...(baseline ? { expectedVersion: baseline.version } : {}) });
      const saved = kind === "location" ? result.location : result.ticketType;
      if (!saved || !uuid.test(saved.id) || !Number.isSafeInteger(saved.version)) throw new Error(failure(503));
      setBaseline(saved); onSaved?.(saved); setMessage("Saved.");
    } catch (error) { const text = error instanceof Error ? error.message : failure(503); setError(text); if (text.startsWith("Conflict:")) setConflict(true); }
    finally { lock.current = false; setPending(false); }
  }
  return (
    <form onSubmit={save} aria-label={kind === "location" ? "Location configuration" : "Ticket category configuration"}
      className="space-y-5 rounded-lg border border-zinc-700 p-4 sm:p-6">
      <fieldset disabled={pending || conflict} className="space-y-4">
        <legend className="mb-4 text-lg font-semibold">{baseline ? `Edit ${baseline.name}` : kind === "location" ? "New venue" : "New ticket category"}</legend>
        {kind === "location" && <p id={`${prefix}-guidance`} className="text-sm text-zinc-300">Changing a venue does not change the venue details already shown on existing events; save those events again to update them.</p>}
        <RecordFields fields={fields} draft={draft} prefix={prefix} disabled={pending || conflict}
          update={(key, value) => setDraft(d => ({ ...d, [key]: value }))} />
      </fieldset>

      {error && <p role="alert">{error}</p>}
      <p role="status" aria-live="polite">{message}</p>
      {conflict && <ReloadVersion />}
      <button type="submit" className="visitor-button disabled:opacity-50" disabled={pending || conflict}>
        {pending ? "Saving…" : kind === "location" ? "Save venue" : "Save ticket category"}
      </button>
    </form>
  );
}
function LocationManager({ locations }: { locations: AdminLocation[] }) {
  const [selected, setSelected] = useState<AdminLocation | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  return <section className="space-y-5"><h2 className="text-xl font-semibold">Venues</h2><ul className="divide-y divide-zinc-700">{locations.map(location => <li key={location.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><p>{location.name} · {location.address}{location.active ? "" : " · not in use"}</p><button type="button" className={button} onClick={() => setSelected(location)}>Edit {location.name}</button></li>)}</ul>{!locations.length && <p>No venues yet.</p>}<button type="button" className={button} onClick={() => { setSelected(undefined); setGeneration(n => n + 1); }}>New venue</button><SupportingForm key={selected ? `${selected.id}-${selected.version}` : `new-${generation}`} kind="location" record={selected} /></section>;
}
function TicketManager({ eventId, ticketTypes }: { eventId: string; ticketTypes: AdminTicketType[] }) {
  const [tickets, setTickets] = useState(ticketTypes);
  const [selected, setSelected] = useState<AdminTicketType | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  return <section className="space-y-5 border-t border-zinc-700 pt-6"><h2 className="text-xl font-semibold">Ticket categories</h2><p className="text-sm text-zinc-300">At least one ticket category that is offered for sale is needed before publishing.</p><ul className="divide-y divide-zinc-700">{tickets.map(ticket => <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><p>{ticket.name} · {formatEuro(ticket.price_cents)} · {ticket.quantity_available === null ? "no limit" : `${ticket.quantity_available} in total`}{ticket.active ? "" : " · not offered"}</p><button type="button" className={button} onClick={() => setSelected(ticket)}>Edit {ticket.name}</button></li>)}</ul>{!tickets.length && <p>No ticket categories yet. Add one before publishing.</p>}<button type="button" className={button} onClick={() => { setSelected(undefined); setGeneration(n => n + 1); }}>New ticket category</button><SupportingForm key={selected ? `${selected.id}-${selected.version}` : `new-${generation}`} kind="ticket" record={selected} eventId={eventId} onSaved={saved => { const ticket = saved as AdminTicketType; setTickets(previous => [...previous.filter(t => t.id !== ticket.id), ticket]); }} /></section>;
}
export default function AdminWorkspace({ section = [] }: { section?: string[] }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [sessionChanged, setSessionChanged] = useState(false);
  useEffect(() => {
    let live = true;
    let eventSeen = false;
    let subject: string | null | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!live) return;
      eventSeen = true;
      const next = session?.user?.id ?? null;
      if (event === "SIGNED_OUT" || (subject !== undefined && subject !== next)) setSessionChanged(true);
      subject = next;
    });
    void supabase.auth.getSession().then(({ data, error }) => {
      if (live && !eventSeen) {
        subject = data.session?.user?.id ?? null;
        if (error || !data.session) setSessionChanged(true);
      }
    }).catch(() => { if (live && !eventSeen) setSessionChanged(true); });
    return () => { live = false; subscription.unsubscribe(); };
  }, []);
  const route = section.join("/");
  const dashboard = !route;
  const list = route === "events";
  const locations = route === "locations";
  const detail = section[0] === "events" && uuid.test(section[1] || "") && section.length === 2;
  const registrations = section[0] === "events" && uuid.test(section[1] || "") && section[2] === "registrations" && section.length === 3;
  const path = dashboard ? "dashboard" : list ? `events?page=${page}&status=${status}` : locations ? `locations?page=${page}` : detail ? `events/${section[1]}` : registrations ? `events/${section[1]}/registrations?page=${page}` : null;
  const read = useRead(sessionChanged ? null : path);
  const data = read.data;
  if (sessionChanged) return <AdminAccess state="session_changed" />;
  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-10 text-zinc-100 sm:px-6">
    <header><p className="text-sm uppercase tracking-widest text-zinc-400">Nerds of Darts · Organisers</p><h1 className="text-3xl font-bold">{dashboard ? "Administration" : detail && data?.event ? data.event.name : route === "events/new" ? "New event" : locations ? "Venues" : registrations ? "Registrations" : "Events"}</h1></header>
    <AdminNav area={route === "events/new" ? "new-event" : locations ? "venues" : "events"} />
    {read.loading && <p role="status">Loading…</p>}
    {read.error && <div role="alert" className="space-y-3"><p>{read.error}</p><Link href="/admin" className={button} prefetch={false}>Sign in again</Link><button type="button" className={button} onClick={read.refresh}>Try again</button></div>}
    {dashboard && data && <section aria-label="Overview" className="space-y-4"><h2 className="text-xl font-semibold">Operate events</h2><dl className="flex flex-wrap gap-6">{(["upcoming", "draft", "published", "completed"] as const).map(key => <div key={key}><dt className="capitalize">{key[0].toUpperCase() + key.slice(1)}</dt><dd className="text-2xl font-semibold">{Number.isSafeInteger(data.counts?.[key]) && data.counts![key] >= 0 ? data.counts![key] : "Unavailable"}</dd></div>)}</dl>{data.warnings?.map((warning, i) => <p role="status" key={i}>{warning}</p>)}<EventRows events={data.events ?? []} /></section>}
    {list && <section className="space-y-4"><label className="flex flex-wrap items-center gap-3">Show<select name="event_filter" className={control} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="all">All events</option>{["draft", "published", "sold_out", "completed", "cancelled"].map(value => <option key={value} value={value}>{statusLabel(value)}</option>)}</select></label>{data && <EventRows events={data.events ?? []} />}{(page > 1 || data?.hasMore === true) && <Pager page={page} more={data?.hasMore === true} disabled={read.loading} setPage={setPage} />}</section>}
    {registrations && data && <section className="space-y-4"><h2 className="text-xl font-semibold">Registrations overview</h2><p>Order/category overview only. No customer or ticket-holder personal information is shown.</p><div className="relative overflow-x-auto"><table className="w-full min-w-[40rem] text-left"><caption className="sr-only">Registration states</caption><thead><tr>{["Order number", "Category", "Quantity", "Order status", "Inventory state", "Payment state"].map(label => <th scope="col" className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{(data.registrations ?? []).map((row, i) => <tr key={i}>{[row.order_number, row.category_name, row.quantity, row.order_status, row.inventory_state, row.payment_state].map((value, j) => <td key={j} className="border-t border-zinc-700 p-3">{value}</td>)}</tr>)}</tbody></table></div>{!data.registrations?.length && <p>No registrations on this page.</p>}<Pager page={page} more={data.hasMore === true} disabled={read.loading} setPage={setPage} /></section>}
    {route === "events/new" && <EventForm key="new-event" />}
    {locations && <><LocationManager locations={data?.locations ?? []} />{(page > 1 || data?.hasMore === true) && <Pager page={page} more={data?.hasMore === true} disabled={read.loading} setPage={setPage} />}</>}
    {detail && data?.event && <><EventTabs eventId={data.event.id} tab="details" /><EventForm key={data.event.id} event={data.event} /><TicketManager key={`tickets-${data.event.id}`} eventId={data.event.id} ticketTypes={data.ticketTypes ?? []} /></>}
    {!dashboard && !list && !locations && !detail && !registrations && route !== "events/new" && <p role="alert">Page not found.</p>}
  </main>;
}
