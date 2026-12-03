import { supabase } from "@/lib/supabase";
import { publicImageSource } from "@/lib/visitor-content";

export type PublicEvent = {
  id: string; name: string; slug: string; starts_at: string; ends_at: string | null;
  short_description: string | null; description: string | null;
  location_name: string | null; location_address: string | null;
  featured_image_url: string | null; catering_included: boolean;
  status: PublicEventStatus;
};
// Drafts are never public. Cancelled and completed events stay visible, clearly labelled, and can never sell.
// Archived events (events.archived_at set by an organiser) are hidden by RLS and by the queries below.
export const PUBLIC_EVENT_STATUSES = ["published", "sold_out", "cancelled", "completed"] as const;
export type PublicEventStatus = (typeof PUBLIC_EVENT_STATUSES)[number];
const publicStatus = (v: unknown): v is PublicEventStatus => (PUBLIC_EVENT_STATUSES as readonly unknown[]).includes(v);
// events: upcoming (published, sold out, cancelled) in date order. past: completed events, newest first.
export type EventListState = { status: "loading" } | { status: "error" } | { status: "success"; events: PublicEvent[]; past: PublicEvent[] };
export const PAST_EVENT_LIMIT = 24;
const EVENT_FIELDS = "id,name,slug,status,starts_at,ends_at,short_description,description,location_name,location_address,featured_image_url,catering_included";
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
const date = (value: unknown): value is string => typeof value === "string" && /T/.test(value) && Number.isFinite(Date.parse(value));
const slugIsSafe = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200
  && value !== "." && value !== ".." && !/[\s/\\?#\u0000-\u001f\u007f]/.test(value);

function publicEvent(value: unknown): PublicEvent | null {
  if (!record(value) || !publicStatus(value.status) || !text(value.id) || !text(value.name)
    || !slugIsSafe(value.slug) || !date(value.starts_at)) return null;
  return {
    id: value.id as string, name: value.name as string, slug: value.slug, starts_at: value.starts_at,
    ends_at: date(value.ends_at) ? value.ends_at : null,
    short_description: text(value.short_description), description: text(value.description),
    location_name: text(value.location_name), location_address: text(value.location_address),
    featured_image_url: publicImageSource(value.featured_image_url), catering_included: value.catering_included === true, status: value.status,
  };
}

export type PublicTicketType = {
  id: string; name: string; description: string | null; price_cents: number;
  quantity_available: number | null; sales_start: string | null; sales_end: string | null; catering_included: boolean;
};
export type TicketListState = { status: "error" } | { status: "success"; ticketTypes: PublicTicketType[] };
export type EventDetailState = { status: "not_found" } | { status: "error" }
  | { status: "success"; event: PublicEvent; tickets: TicketListState };

function publicTicket(value: unknown, eventId: string, now: Date): PublicTicketType | null {
  if (!record(value) || value.active !== true || value.event_id !== eventId || !text(value.id) || !text(value.name)
    || typeof value.price_cents !== "number" || !Number.isSafeInteger(value.price_cents) || value.price_cents < 0) return null;
  const quantity = value.quantity_available;
  if (quantity !== null && (typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity <= 0)) return null;
  if (value.sales_start !== null && (!date(value.sales_start) || Date.parse(value.sales_start) > now.getTime())) return null;
  if (value.sales_end !== null && (!date(value.sales_end) || Date.parse(value.sales_end) < now.getTime())) return null;
  return {
    id: value.id as string, name: value.name as string, description: text(value.description), price_cents: value.price_cents,
    quantity_available: quantity as number | null, sales_start: value.sales_start as string | null,
    sales_end: value.sales_end as string | null, catering_included: value.catering_included === true,
  };
}

export async function loadEventDetail(slug: string, now: Date = new Date()): Promise<EventDetailState> {
  if (!slugIsSafe(slug)) return { status: "not_found" };
  if (!Number.isFinite(now.getTime())) return { status: "error" };
  try {
    const { data, error } = await supabase.from("events").select(EVENT_FIELDS)
      .eq("slug", slug).in("status", [...PUBLIC_EVENT_STATUSES]).is("archived_at", null).maybeSingle();
    if (error) return { status: "error" };
    if (!data || !publicStatus(data.status) || data.slug !== slug) return { status: "not_found" };
    const event = publicEvent(data);
    if (!event) return { status: "error" };
    let tickets: TicketListState = { status: "error" };
    // Only published events offer ticket categories; other states never sell.
    if (event.status !== "published") return { status: "success", event, tickets: { status: "success", ticketTypes: [] } };
    try {
      const { data: rows, error: ticketError } = await supabase.from("ticket_types")
        .select("id,event_id,active,name,description,price_cents,quantity_available,sales_start,sales_end,catering_included")
        .eq("event_id", event.id).eq("active", true).order("price_cents", { ascending: true });
      if (!ticketError && Array.isArray(rows)) {
        const ticketTypes = rows.map(value => publicTicket(value, event.id, now)).filter((ticket): ticket is PublicTicketType => ticket !== null);
        ticketTypes.sort((a, b) => a.price_cents - b.price_cents || a.name.localeCompare(b.name));
        tickets = { status: "success", ticketTypes };
      }
    } catch { /* Keep the published event visible without fabricating ticket availability. */ }
    return { status: "success", event, tickets };
  } catch { return { status: "error" }; }
}

// Publishable client + existing RLS, never privileged visitor reads. Projections
// and defensive checks are additional safeguards, not replacements for RLS.
// Upcoming events are required; past (completed) events are best-effort so a failure
// there never hides the upcoming programme.
export async function loadPublicEvents(now: Date = new Date()): Promise<EventListState> {
  if (!Number.isFinite(now.getTime())) return { status: "error" };
  let events: PublicEvent[];
  try {
    const { data, error } = await supabase.from("events").select(EVENT_FIELDS)
      .in("status", ["published", "sold_out", "cancelled"]).is("archived_at", null).gte("starts_at", now.toISOString()).order("starts_at", { ascending: true });
    if (error || !Array.isArray(data)) return { status: "error" };
    events = data.map(publicEvent).filter((event): event is PublicEvent => event !== null && event.status !== "completed" && Date.parse(event.starts_at) >= now.getTime());
    events.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.name.localeCompare(b.name));
  } catch { return { status: "error" }; }
  let past: PublicEvent[] = [];
  try {
    const { data, error } = await supabase.from("events").select(EVENT_FIELDS)
      .eq("status", "completed").is("archived_at", null).order("starts_at", { ascending: false }).limit(PAST_EVENT_LIMIT);
    if (!error && Array.isArray(data)) {
      past = data.map(publicEvent).filter((event): event is PublicEvent => event !== null && event.status === "completed").slice(0, PAST_EVENT_LIMIT);
      past.sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at) || a.name.localeCompare(b.name));
    }
  } catch { /* Past events are optional; never block the upcoming listing. */ }
  return { status: "success", events, past };
}
