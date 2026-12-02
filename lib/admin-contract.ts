import { isUuid } from "@/lib/checkout-selection";
import { publicImageSource } from "@/lib/visitor-content";

export interface EventInput {
  name: string;
  slug: string;
  short_description: string | null;
  description: string | null;
  starts_at: string;
  ends_at: string | null;
  capacity: number | null;
  status: "draft" | "published" | "sold_out" | "completed" | "cancelled";
  catering_included: boolean;
  featured_image_url: string | null;
  location_id: string | null;
  event_type: "indoor" | "outdoor" | "competition" | "other" | null;
  registration_opens_at: string | null;
  registration_closes_at: string | null;
  organizer_notes: string | null;
}

export interface LocationInput {
  name: string;
  address: string;
  city: string | null;
  postal_code: string | null;
  country: string | null;
  description: string | null;
  map_url: string | null;
  active: boolean;
}
export interface TicketInput {
  name: string;
  description: string | null;
  price_cents: number;
  quantity_available: number | null;
  sales_start: string | null;
  sales_end: string | null;
  active: boolean;
  catering_included: boolean;
}
export interface AdminEvent extends EventInput {
  id: string;
  version: number;
  location_name: string | null;
  location_address: string | null;
}
export interface AdminLocation extends LocationInput {
  id: string;
  version: number;
}
export interface AdminTicketType extends TicketInput {
  id: string;
  event_id: string;
  version: number;
}
export interface AdminRegistration {
  order_number: number;
  category_name: string;
  quantity: number;
  order_status: "pending" | "paid" | "cancelled" | "refunded" | "expired";
  inventory_state: "reserved" | "committed" | "released" | "payment_review";
  payment_state: "unpaid" | "paid" | "payment_review" | "refunded";
}

const LOCATION_KEYS = ["name", "address", "city", "postal_code", "country", "description", "map_url", "active"] as const;
const TICKET_KEYS = ["name", "description", "price_cents", "quantity_available", "sales_start", "sales_end", "active", "catering_included"] as const;
const EVENT_KEYS = ["name", "slug", "short_description", "description", "starts_at", "ends_at", "capacity", "status", "catering_included", "featured_image_url", "location_id", "event_type", "registration_opens_at", "registration_closes_at", "organizer_notes"] as const;
const STATUSES = ["draft", "published", "sold_out", "completed", "cancelled"] as const;
const INT4_MAX = 2147483647;
type Row = Record<string, unknown>;

// Accept JSON records across realms, but not custom prototypes or accessors.
function record(value: unknown): value is Row {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || (Object.getPrototypeOf(prototype) === null &&
    Object.getOwnPropertyDescriptor(prototype, "constructor")?.value?.name === "Object");
}
function pick(value: unknown, keys: readonly string[], exact = true): Row | null {
  if (!record(value)) return null;
  if (exact && (Reflect.ownKeys(value).length !== keys.length || Reflect.ownKeys(value).some(key => typeof key !== "string" || !keys.includes(key)))) return null;
  const result: Row = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return null;
    result[key] = descriptor.value;
  }
  return result;
}
function text(value: unknown, max: number, required = false): string | null | undefined {
  if (value === null && !required) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > max || (required && !trimmed) || /\u0000/.test(trimmed) ? undefined : trimmed;
}
function integer(value: unknown, min: number, max = INT4_MAX): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function member<T extends string>(value: unknown, choices: readonly T[]): value is T {
  return typeof value === "string" && choices.includes(value as T);
}
function dateTime(value: unknown, nullable = true): string | null | undefined {
  if (value === null && nullable) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(trimmed);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, zone] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (m < 1 || m > 12 || d < 1 || d > days[m - 1] || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) || !Number.isFinite(Date.parse(trimmed))) return undefined;
  return trimmed;
}

function publicMapUrl(value: string): boolean {
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password || url.hash ||
        !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/.test(host) || host.includes(":")) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b] = host.split(".").map(Number);
      if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return false;
    }
    for (const key of url.searchParams.keys()) {
      if (/token|secret|password|passwd|credential|authorization|signature|session|api.?key|^key$|^auth$|^code$|^jwt$/i.test(key)) return false;
    }
    return true;
  } catch { return false; }
}

export function parseLocationInput(value: unknown): LocationInput | null {
  const row = pick(value, LOCATION_KEYS);
  if (!row) return null;
  const name = text(row.name, 160, true), address = text(row.address, 500, true);
  const city = text(row.city, 120), postal_code = text(row.postal_code, 32), country = text(row.country, 80);
  const description = text(row.description, 2000), map_url = text(row.map_url, 2048);
  if (!name || !address || city === undefined || postal_code === undefined || country === undefined || description === undefined ||
      map_url === undefined || (map_url !== null && !publicMapUrl(map_url)) || typeof row.active !== "boolean") return null;
  return { name, address, city, postal_code, country, description, map_url, active: row.active };
}

export function parseTicketInput(value: unknown): TicketInput | null {
  const row = pick(value, TICKET_KEYS);
  if (!row) return null;
  const name = text(row.name, 160, true), description = text(row.description, 2000);
  const sales_start = dateTime(row.sales_start), sales_end = dateTime(row.sales_end);
  if (!name || description === undefined || !integer(row.price_cents, 0) ||
      (row.quantity_available !== null && !integer(row.quantity_available, 0)) || sales_start === undefined || sales_end === undefined ||
      (sales_start !== null && sales_end !== null && Date.parse(sales_start) >= Date.parse(sales_end)) ||
      typeof row.active !== "boolean" || typeof row.catering_included !== "boolean") return null;
  return { name, description, price_cents: row.price_cents, quantity_available: row.quantity_available as number | null,
    sales_start, sales_end, active: row.active, catering_included: row.catering_included };
}

export function projectAdminEvent(value: unknown): AdminEvent | null {
  const input = parseEventInput(pick(value, EVENT_KEYS, false));
  const row = pick(value, ["id", "version", "location_name", "location_address"], false);
  if (!input || !row || !isUuid(row.id) || !integer(row.version, 1, Number.MAX_SAFE_INTEGER)) return null;
  const location_name = text(row.location_name, 160), location_address = text(row.location_address, 500);
  if (location_name === undefined || location_address === undefined) return null;
  return { ...input, id: row.id, version: row.version, location_name, location_address };
}

export function projectAdminLocation(value: unknown): AdminLocation | null {
  const input = parseLocationInput(pick(value, LOCATION_KEYS, false));
  const row = pick(value, ["id", "version"], false);
  if (!input || !row || !isUuid(row.id) || !integer(row.version, 1, Number.MAX_SAFE_INTEGER)) return null;
  return { ...input, id: row.id, version: row.version };
}

export function projectAdminTicketType(value: unknown): AdminTicketType | null {
  const input = parseTicketInput(pick(value, TICKET_KEYS, false));
  const row = pick(value, ["id", "event_id", "version"], false);
  if (!input || !row || !isUuid(row.id) || !isUuid(row.event_id) || !integer(row.version, 1, Number.MAX_SAFE_INTEGER)) return null;
  return { ...input, id: row.id, event_id: row.event_id, version: row.version };
}

// Aggregate overview only. Never spread a registration/order row: even its UUID
// is intentionally excluded, alongside customer, holder and provider fields.
export function projectAdminRegistration(value: unknown): AdminRegistration | null {
  const row = pick(value, ["order_number", "category_name", "quantity", "order_status", "inventory_state", "payment_state"], false);
  if (!row) return null;
  const category_name = text(row.category_name, 160, true);
  if (!category_name || !integer(row.order_number, 1, Number.MAX_SAFE_INTEGER) || !integer(row.quantity, 1) ||
      !member(row.order_status, ["pending", "paid", "cancelled", "refunded", "expired"]) ||
      !member(row.inventory_state, ["reserved", "committed", "released", "payment_review"]) ||
      !member(row.payment_state, ["unpaid", "paid", "payment_review", "refunded"])) return null;
  return { order_number: row.order_number, category_name, quantity: row.quantity, order_status: row.order_status,
    inventory_state: row.inventory_state, payment_state: row.payment_state };
}

// This is a pure preflight, not authorization: the transaction must additionally
// check the managed location is active, category availability and inventory.
export function publicationTransitionAllowed(from: string | null, to: string, input: EventInput, nowMs = Date.now()): boolean {
  const parsed = parseEventInput(input);
  if (!parsed || !Number.isFinite(nowMs) || !member(to, STATUSES) || parsed.status !== to || (from !== null && !member(from, STATUSES))) return false;
  if (from === null) return to === "draft";
  if ((from === "completed" || from === "cancelled") && to !== from) return false;
  if (to === "sold_out" && from !== "published" && from !== "sold_out") return false;
  if (to === "published" && (!parsed.description || !parsed.location_id || !parsed.ends_at ||
      Date.parse(parsed.starts_at) <= nowMs || Date.parse(parsed.ends_at) <= nowMs)) return false;
  if (to === "completed" && (!parsed.ends_at || Date.parse(parsed.ends_at) > nowMs)) return false;
  return true;
}

export function parseEventInput(value: unknown): EventInput | null {
  const row = pick(value, EVENT_KEYS);
  if (!row) return null;
  const name = text(row.name, 160, true), slug = text(row.slug, 160, true);
  const short_description = text(row.short_description, 500), description = text(row.description, 20000), organizer_notes = text(row.organizer_notes, 10000);
  const starts_at = dateTime(row.starts_at, false), ends_at = dateTime(row.ends_at);
  const registration_opens_at = dateTime(row.registration_opens_at), registration_closes_at = dateTime(row.registration_closes_at);
  const featured_image_url = text(row.featured_image_url, 2048);
  if (!name || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || short_description === undefined || description === undefined || organizer_notes === undefined ||
      !starts_at || ends_at === undefined || registration_opens_at === undefined || registration_closes_at === undefined ||
      (row.capacity !== null && !integer(row.capacity, 1)) || !member(row.status, STATUSES) || typeof row.catering_included !== "boolean" ||
      featured_image_url === undefined || (featured_image_url !== null && !publicImageSource(featured_image_url)) ||
      (row.location_id !== null && !isUuid(row.location_id)) || (row.event_type !== null && !member(row.event_type, ["indoor", "outdoor", "competition", "other"]))) return null;
  const start = Date.parse(starts_at);
  if ((ends_at !== null && Date.parse(ends_at) <= start) ||
      (registration_opens_at !== null && Date.parse(registration_opens_at) >= start) ||
      (registration_closes_at !== null && Date.parse(registration_closes_at) > start) ||
      (registration_opens_at !== null && registration_closes_at !== null && Date.parse(registration_opens_at) >= Date.parse(registration_closes_at))) return null;
  return { name, slug, short_description, description, starts_at, ends_at, capacity: row.capacity as number | null, status: row.status,
    catering_included: row.catering_included, featured_image_url, location_id: row.location_id as string | null,
    event_type: row.event_type as EventInput["event_type"], registration_opens_at, registration_closes_at, organizer_notes };
}
