"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import AdminAccess from "@/components/admin/AdminAccess";
import type { AdminEvent, AdminLocation, AdminTicketType, AdminRegistration, EventInput, LocationInput, TicketInput } from "@/lib/admin-contract";

type Data = { success: true; counts?: { upcoming: number; draft: number; published: number; completed: number }; events?: AdminEvent[]; warnings?: string[]; event?: AdminEvent; ticketTypes?: AdminTicketType[]; location?: AdminLocation; ticketType?: AdminTicketType; locations?: AdminLocation[]; registrations?: AdminRegistration[]; page?: number; hasMore?: boolean };
const control = "min-h-11 rounded-lg border border-zinc-500 bg-zinc-950 px-3 py-2 text-zinc-100 disabled:opacity-50";
const button = "visitor-button visitor-button-secondary disabled:opacity-50";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function failure(status: number) {
  if (status === 401) return "Sign in again and explicitly verify admin access at /admin.";
  if (status === 403) return "Forbidden: this account is not authorized for this action.";
  if (status === 409) return "Conflict: the version or event state changed. Your edits were kept. Reload to review the latest version before saving again.";
  if (status === 400) return "Check the form fields, dates, capacity and publication requirements. No successful save was confirmed.";
  if (status === 404) return "This record was not found.";
  return "Administration unavailable. Required SQL/RPC setup may be pending, or hosted writes may be disabled. No successful change was confirmed. Do not assume inventory is available.";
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
  return events.length ? <ul className="divide-y divide-zinc-700">{events.map(event => <li key={event.id} className="flex flex-wrap items-center justify-between gap-3 py-4"><div><h2 className="font-semibold">{event.name}</h2><p className="text-sm text-zinc-300">{event.status} · {event.starts_at} · {event.location_name || "No location"}</p></div><div className="flex flex-wrap gap-2"><Link className={button} href={`/admin/events/${event.id}`} prefetch={false}>Configure {event.name}</Link><Link className={button} href={`/admin/events/${event.id}/ops/overview`} prefetch={false}>Operations</Link><Link className={button} href={`/admin/events/${event.id}/ops/checkin`} prefetch={false}>Check-in</Link><Link className={button} href={`/admin/events/${event.id}/registrations`} prefetch={false}>Registrations</Link>{event.status === "published" && <Link className={button} href={`/events/${encodeURIComponent(event.slug)}`} prefetch={false}>Visitor page</Link>}</div></li>)}</ul> : <p>No events on this page.</p>;
}
type Field = { key: string; label: string; kind?: "textarea" | "bool" | "int" | "date" | "location"; required?: boolean; max?: number; min?: number; options?: string[]; initial?: string | boolean };
type Draft = Record<string, string | boolean>;
const eventFields: Field[] = [
  { key: "name", label: "Event name", required: true, max: 160 },
  { key: "slug", label: "Slug (lowercase letters, numbers and hyphens)", required: true, max: 160 },
  { key: "short_description", label: "Short description", max: 500 },
  { key: "description", label: "Description (plain text)", kind: "textarea", max: 20000 },
  { key: "starts_at", label: "Starts at (ISO with timezone)", kind: "date", required: true },
  { key: "ends_at", label: "Ends at (ISO with timezone)", kind: "date" },
  { key: "capacity", label: "Event capacity (blank = no event limit)", kind: "int", min: 1 },
  { key: "status", label: "Event status", options: ["draft", "published", "sold_out", "completed", "cancelled"], initial: "draft", required: true },
  { key: "catering_included", label: "Catering included", kind: "bool" },
  { key: "featured_image_url", label: "Featured image public URL", max: 2048 },
  { key: "location_id", label: "Managed location", kind: "location" },
  { key: "event_type", label: "Event type", options: ["indoor", "outdoor", "competition", "other"] },
  { key: "registration_opens_at", label: "Registration opens at (ISO with timezone)", kind: "date" },
  { key: "registration_closes_at", label: "Registration closes at (ISO with timezone)", kind: "date" },
  { key: "organizer_notes", label: "Private organizer notes (not public)", kind: "textarea", max: 10000 },
];
function initialDraft(fields: Field[], source?: object): Draft {
  const record = Object.fromEntries(Object.entries(source ?? {}));
  return Object.fromEntries(fields.map(field => [field.key, field.kind === "bool" ? (record[field.key] ?? field.initial ?? false) : String(record[field.key] ?? field.initial ?? "")]));
}
function formPayload(fields: Field[], draft: Draft) {
  const payload: Record<string, string | number | boolean | null> = {};
  for (const field of fields) {
    if (field.kind === "bool") { payload[field.key] = draft[field.key] === true; continue; }
    const value = String(draft[field.key]).trim();
    if (!value) { if (field.required) throw new Error(`${field.label} is required.`); payload[field.key] = null; continue; }
    if (field.max && value.length > field.max) throw new Error(`${field.label} is too long (maximum ${field.max}).`);
    if (field.kind === "int") {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < (field.min ?? 0) || Number(value) > 2147483647) throw new Error(`${field.label} must be a whole number between ${field.min ?? 0} and 2147483647.`);
      payload[field.key] = Number(value);
    } else {
      if (field.kind === "date" && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))) throw new Error(`${field.label}: include seconds and a timezone, UTC Z or an explicit offset such as +01:00.`);
      if (field.options && !field.options.includes(value)) throw new Error(`${field.label} is invalid.`);
      if (field.kind === "location" && !uuid.test(value)) throw new Error("Select a managed location.");
      if (field.key === "slug" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw new Error("Slug must use lowercase letters, numbers and single hyphens.");
      payload[field.key] = value;
    }
  }
  return payload;
}
function LocationSelector({ value, onChange, disabled, fieldId }: { value: string; onChange: (value: string) => void; disabled: boolean; fieldId: string }) {
  const [page, setPage] = useState(1);
  const read = useRead(`locations?page=${page}`);
  const options = read.data?.locations ?? [];
  return <div className="space-y-2"><select id={fieldId} name="location_id" className={control + " w-full"} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}><option value="">No managed location</option>{value && !options.some(location => location.id === value) && <option value={value}>Current selected location ({value})</option>}{options.map(location => <option key={location.id} value={location.id}>{location.name}{location.active ? "" : " (inactive)"} — {location.address}</option>)}</select><p className="text-sm text-zinc-400">Only active locations can be used for publication. Browse pages without clearing your selection.</p>{read.loading && <p role="status">Loading locations…</p>}{read.error && <p role="alert">{read.error}</p>}<Pager page={page} more={read.data?.hasMore === true} disabled={disabled || read.loading} setPage={setPage} /></div>;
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
      if (!baseline && input.status !== "draft") throw new Error("New events must first be saved as draft. Add ticket categories before publishing.");
      const confirmTransition = Boolean(baseline && input.status !== baseline.status && (baseline.status === "published" || input.status === "completed" || input.status === "cancelled"));
      if (confirmTransition && !window.confirm("Confirm event status change: unpublishing, completing or cancelling may affect registration. Completed and cancelled states are terminal. Continue?")) return;
      const result = await request(baseline ? `events/${baseline.id}` : "events", baseline ? "PATCH" : "POST", { event: input, ...(baseline ? { expectedVersion: baseline.version, confirmTransition } : {}) });
      if (!result.event || !uuid.test(result.event.id) || !Number.isSafeInteger(result.event.version)) throw new Error(failure(503));
      setBaseline(result.event); setMessage("Event saved. Server accepted this version; inventory remains server-authoritative.");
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
        <legend className="mb-4 text-xl font-semibold">{baseline ? "Configure event" : "Create draft event"}</legend>
        <p id="event-guidance" className="text-sm text-zinc-300">
          Dates: enter ISO 8601 with UTC Z or an explicit offset, e.g. 2030-06-15T18:00:00+02:00.
          Blank optional fields are saved as null. Publishing requires a future event, description,
          active managed location and active valid ticket category. Completed is terminal;
          completion requires the event to have ended. Registration-window fields
          are planning metadata; checkout does not enforce them yet.
        </p>
        <RecordFields fields={eventFields} draft={draft} prefix="event" disabled={pending || conflict}
          update={(key, value) => setDraft(d => ({ ...d, [key]: value }))} />
      </fieldset>
      {baseline && <p className="text-sm text-zinc-400">Expected version: {baseline.version}. Location changes refresh the event snapshot only on save.</p>}
      {error && <p role="alert">{error}</p>}
      <p role="status" aria-live="polite">{message}</p>
      {conflict && <ReloadVersion />}
      <button type="submit" className="visitor-button disabled:opacity-50" disabled={pending || conflict}>{pending ? "Saving…" : "Save event"}</button>
    </form>
  );
}
const locationFields: Field[] = [
  { key: "name", label: "Location name", required: true, max: 160 },
  { key: "address", label: "Address", required: true, max: 500 },
  { key: "city", label: "City", max: 120 },
  { key: "postal_code", label: "Postal code", max: 32 },
  { key: "country", label: "Country", max: 80 },
  { key: "description", label: "Location description", kind: "textarea", max: 2000 },
  { key: "map_url", label: "Public map URL (HTTPS, no credentials or secret parameters)", max: 2048 },
  { key: "active", label: "Location active", kind: "bool", initial: true },
];
const ticketFields: Field[] = [
  { key: "name", label: "Category name", required: true, max: 160 },
  { key: "description", label: "Category description", kind: "textarea", max: 2000 },
  { key: "price_cents", label: "Price (EUR integer cents; 1250 = €12.50)", kind: "int", required: true, initial: "0" },
  { key: "quantity_available", label: "Total category quota (not remaining; blank = no category limit)", kind: "int" },
  { key: "sales_start", label: "Sales start (ISO with timezone)", kind: "date" },
  { key: "sales_end", label: "Sales end (ISO with timezone)", kind: "date" },
  { key: "active", label: "Category active", kind: "bool", initial: true },
  { key: "catering_included", label: "Category catering included", kind: "bool" },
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
          {field.options.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      ) : field.kind === "textarea" ? (
        <textarea id={id} name={field.key} className={control + " w-full"} rows={4} maxLength={field.max}
          value={String(draft[field.key])} onChange={e => update(field.key, e.target.value)} />
      ) : (
        <input id={id} name={field.key} className={control + (field.kind === "bool" ? " min-w-11" : " w-full")}
          type={field.kind === "bool" ? "checkbox" : "text"} inputMode={field.kind === "int" ? "numeric" : undefined}
          required={field.required} maxLength={field.max}
          aria-describedby={field.kind === "date" ? `${prefix}-guidance` : undefined}
          {...(field.kind === "bool" ? { checked: draft[field.key] === true } : { value: String(draft[field.key]) })}
          onChange={e => update(field.key, field.kind === "bool" ? e.target.checked : e.target.value)} />
      )}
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
      if (baseline?.active && !input.active && !window.confirm(`Deactivate this ${kind === "ticket" ? "ticket category" : "location"}? Existing records are not deleted. Continue?`)) return;
      const base = kind === "location" ? "locations" : `events/${eventId}/ticket-types`;
      const result = await request(baseline ? `${base}/${baseline.id}` : base, baseline ? "PATCH" : "POST", { [kind === "location" ? "location" : "ticketType"]: input, ...(baseline ? { expectedVersion: baseline.version } : {}) });
      const saved = kind === "location" ? result.location : result.ticketType;
      if (!saved || !uuid.test(saved.id) || !Number.isSafeInteger(saved.version)) throw new Error(failure(503));
      setBaseline(saved); onSaved?.(saved); setMessage("Saved. Server accepted this version. Reload the list to refresh its snapshot; inventory is not guaranteed.");
    } catch (error) { const text = error instanceof Error ? error.message : failure(503); setError(text); if (text.startsWith("Conflict:")) setConflict(true); }
    finally { lock.current = false; setPending(false); }
  }
  return (
    <form onSubmit={save} aria-label={kind === "location" ? "Location configuration" : "Ticket category configuration"}
      className="space-y-5 rounded-lg border border-zinc-700 p-4 sm:p-6">
      <fieldset disabled={pending || conflict} className="space-y-4">
        <legend className="mb-4 text-lg font-semibold">{baseline ? "Configure" : "Create"} {kind === "location" ? "location" : "ticket category"}</legend>
        <p id={`${prefix}-guidance`} className="text-sm text-zinc-300">
          {kind === "location"
            ? "Location edits do not retroactively overwrite event location snapshots. Optional blank fields become null."
            : "EUR prices are whole cents, never decimal euros. Quota is total allocation, not remaining inventory. Event capacity still applies. Use ISO dates with UTC Z or an explicit offset (+01:00). Optional blanks become null. Maximum 200 categories per event."}
        </p>
        <RecordFields fields={fields} draft={draft} prefix={prefix} disabled={pending || conflict}
          update={(key, value) => setDraft(d => ({ ...d, [key]: value }))} />
      </fieldset>
      {baseline && <p className="text-sm text-zinc-400">Expected version: {baseline.version}</p>}
      {error && <p role="alert">{error}</p>}
      <p role="status" aria-live="polite">{message}</p>
      {conflict && <ReloadVersion />}
      <button type="submit" className="visitor-button disabled:opacity-50" disabled={pending || conflict}>
        {pending ? "Saving…" : kind === "location" ? "Save location" : "Save ticket category"}
      </button>
    </form>
  );
}
function LocationManager({ locations }: { locations: AdminLocation[] }) {
  const [selected, setSelected] = useState<AdminLocation | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  return <section className="space-y-5"><h2 className="text-xl font-semibold">Manage locations</h2><ul className="divide-y divide-zinc-700">{locations.map(location => <li key={location.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><p>{location.name} · {location.address} · {location.active ? "active" : "inactive"}</p><button type="button" className={button} onClick={() => setSelected(location)}>Edit {location.name}</button></li>)}</ul>{!locations.length && <p>No locations on this page.</p>}<button type="button" className={button} onClick={() => { setSelected(undefined); setGeneration(n => n + 1); }}>New location</button><SupportingForm key={selected ? `${selected.id}-${selected.version}` : `new-${generation}`} kind="location" record={selected} /></section>;
}
function TicketManager({ eventId, ticketTypes }: { eventId: string; ticketTypes: AdminTicketType[] }) {
  const [tickets, setTickets] = useState(ticketTypes);
  const [selected, setSelected] = useState<AdminTicketType | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  return <section className="space-y-5 border-t border-zinc-700 pt-6"><h2 className="text-xl font-semibold">Ticket categories</h2><p>Active categories and valid sales windows are required for publication. Changes are validated against live capacity by the server.</p><ul className="divide-y divide-zinc-700">{tickets.map(ticket => <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><p>{ticket.name} · EUR {ticket.price_cents} cents · total quota {ticket.quantity_available ?? "no category limit"} · {ticket.active ? "active" : "inactive"}</p><button type="button" className={button} onClick={() => setSelected(ticket)}>Edit {ticket.name}</button></li>)}</ul>{!tickets.length && <p>No ticket categories yet. Create one before publishing.</p>}<button type="button" className={button} onClick={() => { setSelected(undefined); setGeneration(n => n + 1); }}>New ticket category</button><SupportingForm key={selected ? `${selected.id}-${selected.version}` : `new-${generation}`} kind="ticket" record={selected} eventId={eventId} onSaved={saved => { const ticket = saved as AdminTicketType; setTickets(previous => [...previous.filter(t => t.id !== ticket.id), ticket]); }} /></section>;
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
    <header className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-sm uppercase tracking-widest text-zinc-400">Nerds of Darts</p><h1 className="text-3xl font-bold">Administration</h1></div><Link href="/" className={button} prefetch={false}>Visitor site</Link></header>
    <nav aria-label="Administration" className="flex flex-wrap gap-3"><Link href="/admin" className={button} prefetch={false}>Operate</Link><Link href="/admin/events" className={button} prefetch={false}>Events</Link><Link href="/admin/events/new" className={button} prefetch={false}>New event</Link><Link href="/admin/locations" className={button} prefetch={false}>Locations</Link><Link href="/admin/orders" className={button} prefetch={false}>Orders</Link></nav>
    <aside className="rounded-lg border border-zinc-600 p-4 text-sm text-zinc-300">A11 staged administration: required SQL and authorization must be installed before use. Hosted writes are disabled for this phase. Counts and registrations are server-reported snapshots, not an inventory or payment guarantee. Roles are checked by the server on every request.</aside>
    {read.loading && <p role="status">Loading administration…</p>}
    {read.error && <div role="alert" className="space-y-3"><p>{read.error}</p><Link href="/admin" className={button} prefetch={false}>Verify access</Link><button type="button" className={button} onClick={read.refresh}>Retry read</button></div>}
    {dashboard && data && <section aria-label="Overview" className="space-y-4"><h2 className="text-xl font-semibold">Operate events</h2><dl className="flex flex-wrap gap-6">{(["upcoming", "draft", "published", "completed"] as const).map(key => <div key={key}><dt className="capitalize">{key[0].toUpperCase() + key.slice(1)}</dt><dd className="text-2xl font-semibold">{Number.isSafeInteger(data.counts?.[key]) && data.counts![key] >= 0 ? data.counts![key] : "Unavailable"}</dd></div>)}</dl>{data.warnings?.map((warning, i) => <p role="status" key={i}>{warning}</p>)}<EventRows events={data.events ?? []} /></section>}
    {list && <section className="space-y-4"><h2 className="text-xl font-semibold">Events</h2><label className="flex flex-wrap items-center gap-3">Status<select name="event_filter" className={control} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="all">All statuses</option>{["draft", "published", "sold_out", "completed", "cancelled"].map(value => <option key={value} value={value}>{value}</option>)}</select></label>{data && <EventRows events={data.events ?? []} />}<Pager page={page} more={data?.hasMore === true} disabled={read.loading} setPage={setPage} /></section>}
    {registrations && data && <section className="space-y-4"><h2 className="text-xl font-semibold">Registrations overview</h2><p>Order/category overview only. No customer or ticket-holder personal information is shown.</p><div className="overflow-x-auto"><table className="w-full text-left"><caption className="sr-only">Registration states</caption><thead><tr>{["Order number", "Category", "Quantity", "Order status", "Inventory state", "Payment state"].map(label => <th scope="col" className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{(data.registrations ?? []).map((row, i) => <tr key={i}>{[row.order_number, row.category_name, row.quantity, row.order_status, row.inventory_state, row.payment_state].map((value, j) => <td key={j} className="border-t border-zinc-700 p-3">{value}</td>)}</tr>)}</tbody></table></div>{!data.registrations?.length && <p>No registrations on this page.</p>}<Pager page={page} more={data.hasMore === true} disabled={read.loading} setPage={setPage} /></section>}
    {route === "events/new" && <EventForm key="new-event" />}
    {locations && <><LocationManager locations={data?.locations ?? []} /><Pager page={page} more={data?.hasMore === true} disabled={read.loading} setPage={setPage} /><button type="button" className={button} disabled={read.loading} onClick={read.refresh}>Reload locations list</button></>}
    {detail && data?.event && <><nav aria-label="Event context" className="flex flex-wrap gap-2">{(["overview", "participants", "checkin", "teams", "schedule", "orders"] as const).map(t => <Link key={t} className={button} href={`/admin/events/${data.event!.id}/ops/${t}`} prefetch={false}>{t === "checkin" ? "Check-in" : t[0].toUpperCase() + t.slice(1)}</Link>)}</nav><EventForm key={data.event.id} event={data.event} /><TicketManager key={`tickets-${data.event.id}`} eventId={data.event.id} ticketTypes={data.ticketTypes ?? []} /></>}
    {!dashboard && !list && !locations && !detail && !registrations && route !== "events/new" && <p role="alert">Unknown administration page.</p>}
  </main>;
}
