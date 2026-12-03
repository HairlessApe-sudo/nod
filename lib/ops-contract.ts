// Pure input contracts for event-operations endpoints. No I/O; safe to unit test.
// The SQL functions re-validate everything; these checks reject malformed input early
// and guarantee only allow-listed keys ever reach the database.

export const CAPABILITIES = ["events.read", "events.manage", "inventory.read", "orders.read", "participants.read", "dietary.read", "checkin",
  "checkin.correct", "teams.manage", "schedule.manage", "waitlist.read", "waitlist.manage", "audit.read"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const OPS_TABS = ["overview", "participants", "teams", "schedule", "checkin", "waitlist", "finance", "audit"] as const;
export type OpsTab = (typeof OPS_TABS)[number];
export const ORDER_FILTERS = ["all", "paid", "pending", "review", "cancelled"] as const;
export const PARTICIPANT_FILTERS = ["all", "incomplete", "unclaimed", "checked_in", "not_checked_in", "unassigned"] as const;
export const WAITLIST_STATUSES = ["waiting", "contacted", "converted", "withdrawn"] as const;

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
// Realm-independent plain-object check: the prototype chain must be exactly one level (or none),
// which rejects arrays, class instances and objects with injected prototypes.
const plain = (v: unknown): v is Row => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || Object.getPrototypeOf(proto) === null;
};
const exactKeys = (v: Row, required: string[], optional: string[] = []) =>
  required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
function text(v: unknown, max: number, required: boolean): string | null | undefined {
  if (v === null || v === undefined) return required ? undefined : null;
  if (typeof v !== "string" || v.length > max * 4) return undefined;
  const t = v.trim();
  if (t.length > max || CONTROL.test(t) || (required && !t)) return undefined;
  return t || null;
}
export function validInstant(v: unknown): v is string {
  if (typeof v !== "string" || !ISO.test(v)) return false;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return false;
  // Reject impossible calendar dates that Date.parse would roll over (e.g. 2030-02-30).
  const [y, m, d] = v.slice(0, 10).split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

export function parseSearch(v: string | null, max = 120): string | null | undefined {
  if (v === null) return null;
  return text(v, max, false);
}
export function parsePage(v: string | null): number | null {
  const raw = v ?? "1";
  return /^[1-9][0-9]{0,4}$/.test(raw) && Number(raw) <= 10000 ? Number(raw) : null;
}
export function parseCheckinReference(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (/^[0-9]{1,12}$/.test(t)) return t;
  const qr = t.replace(/^NOD1:/i, "");
  return UUID.test(qr) ? `NOD1:${qr.toLowerCase()}` : null;
}
export function parseReason(v: unknown): string | null {
  const t = text(v, 300, true);
  return typeof t === "string" && t.length >= 3 ? t : null;
}
export function parseSettings(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["requireClaim", "requirePhone", "requireDietaryConfirmation"])) return null;
  if (![v.requireClaim, v.requirePhone, v.requireDietaryConfirmation].every(x => typeof x === "boolean")) return null;
  return { requireClaim: v.requireClaim as boolean, requirePhone: v.requirePhone as boolean, requireDietaryConfirmation: v.requireDietaryConfirmation as boolean };
}
export function parseTeam(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["name", "colourId"], ["teamId"])) return null;
  const name = text(v.name, 60, true);
  if (typeof name !== "string") return null;
  if (v.colourId !== null && !isUuid(v.colourId)) return null;
  if (v.teamId !== undefined && v.teamId !== null && !isUuid(v.teamId)) return null;
  return { name, colourId: (v.colourId as string | null), teamId: (v.teamId as string | null | undefined) ?? null };
}
export function parseAssignment(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["ticketId", "teamId"]) || !isUuid(v.ticketId) || (v.teamId !== null && !isUuid(v.teamId))) return null;
  return { ticketId: v.ticketId as string, teamId: v.teamId as string | null };
}
export function parseDistribution(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["apply"], ["expectedUnassigned"]) || typeof v.apply !== "boolean") return null;
  const n = v.expectedUnassigned;
  if (v.apply && !(typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 100000)) return null;
  return { apply: v.apply, expectedUnassigned: v.apply ? (n as number) : null };
}
export function parseScheduleEntry(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["title", "startsAt", "endsAt", "published", "teamIds"], ["description", "location", "gameId", "notes"])) return null;
  const title = text(v.title, 120, true), description = text(v.description, 1000, false), location = text(v.location, 120, false), notes = text(v.notes, 2000, false);
  if (typeof title !== "string" || description === undefined || location === undefined || notes === undefined) return null;
  if (!validInstant(v.startsAt) || !validInstant(v.endsAt) || Date.parse(v.endsAt) <= Date.parse(v.startsAt)) return null;
  if (Date.parse(v.endsAt) - Date.parse(v.startsAt) > 24 * 3600e3 || typeof v.published !== "boolean") return null;
  if (!Array.isArray(v.teamIds) || v.teamIds.length > 20 || !v.teamIds.every(isUuid) || new Set(v.teamIds.map(x => (x as string).toLowerCase())).size !== v.teamIds.length) return null;
  if (v.gameId !== undefined && v.gameId !== null && !isUuid(v.gameId)) return null;
  return { title, description, location, notes, startsAt: v.startsAt, endsAt: v.endsAt, published: v.published, teamIds: v.teamIds as string[], gameId: (v.gameId as string | null | undefined) ?? null };
}
export function parseGame(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["name"], ["shortDescription", "rules", "durationMinutes"])) return null;
  const name = text(v.name, 80, true), shortDescription = text(v.shortDescription, 300, false), rules = text(v.rules, 4000, false);
  if (typeof name !== "string" || shortDescription === undefined || rules === undefined) return null;
  const d = v.durationMinutes;
  if (d !== undefined && d !== null && !(typeof d === "number" && Number.isSafeInteger(d) && d >= 1 && d <= 999)) return null;
  return { name, shortDescription, rules, durationMinutes: (d as number | null | undefined) ?? null };
}
export function parseParticipantFields(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["firstName", "lastName", "dietaryConfirmed"], ["phone", "dietaryRequirements"])) return null;
  const firstName = text(v.firstName, 128, true), lastName = text(v.lastName, 128, true), phone = text(v.phone, 32, false), dietaryRequirements = text(v.dietaryRequirements, 500, false);
  if (typeof firstName !== "string" || typeof lastName !== "string" || phone === undefined || dietaryRequirements === undefined || typeof v.dietaryConfirmed !== "boolean") return null;
  if (phone !== null && !/^\+?[0-9 ()-]{6,32}$/.test(phone)) return null;
  return { firstName, lastName, phone, dietaryRequirements, dietaryConfirmed: v.dietaryConfirmed };
}
export function parseWaitlistJoin(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["eventId", "email", "name"], ["ticketTypeId"]) || !isUuid(v.eventId)) return null;
  if (v.ticketTypeId !== undefined && v.ticketTypeId !== null && !isUuid(v.ticketTypeId)) return null;
  const email = text(v.email, 254, true), name = text(v.name, 160, true);
  if (typeof email !== "string" || typeof name !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { eventId: v.eventId, ticketTypeId: (v.ticketTypeId as string | null | undefined) ?? null, email: email.toLowerCase(), name };
}
export function parseWaitlistUpdate(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["status"], ["note"]) || !(WAITLIST_STATUSES as readonly unknown[]).includes(v.status)) return null;
  const note = text(v.note, 500, false);
  if (note === undefined) return null;
  return { status: v.status as string, note };
}

// QR payload for a ticket: a random token only, never personal information.
export const ticketQrPayload = (qrToken: string) => (UUID.test(qrToken) ? `NOD1:${qrToken.toLowerCase()}` : null);

// ---- NOD-19 additions ---------------------------------------------------------------
export function parseDuplicate(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["name", "slug", "startsAt"], ["endsAt"])) return null;
  const name = text(v.name, 160, true);
  if (typeof name !== "string" || typeof v.slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.slug) || v.slug.length > 160) return null;
  if (!validInstant(v.startsAt) || (v.endsAt !== undefined && v.endsAt !== null && (!validInstant(v.endsAt) || Date.parse(v.endsAt) <= Date.parse(v.startsAt)))) return null;
  return { name, slug: v.slug, startsAt: v.startsAt, endsAt: (v.endsAt as string | null | undefined) ?? null };
}
export const EXPENSE_CATEGORIES = ["venue", "materials", "food", "prizes", "other"] as const;
export function parseExpense(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["description", "date", "amountCents", "category", "estimate"])) return null;
  const description = text(v.description, 200, true);
  if (typeof description !== "string" || typeof v.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.date) || !validInstant(`${v.date}T00:00:00Z`)) return null;
  if (!(typeof v.amountCents === "number" && Number.isSafeInteger(v.amountCents) && v.amountCents >= 0 && v.amountCents <= 100000000)) return null;
  if (!(EXPENSE_CATEGORIES as readonly unknown[]).includes(v.category) || typeof v.estimate !== "boolean") return null;
  return { description, date: v.date, amountCents: v.amountCents, category: v.category as string, estimate: v.estimate };
}
export function parseNotify(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["kind", "message"]) || (v.kind !== "event_cancelled" && v.kind !== "event_update")) return null;
  const message = text(v.message, 2000, true);
  return typeof message === "string" ? { kind: v.kind as string, message } : null;
}
export function parseRetention(v: unknown) {
  if (!plain(v) || !exactKeys(v, ["until", "reason"])) return null;
  if (v.until === null) return { until: null, reason: null };
  const reason = text(v.reason, 300, true);
  return validInstant(v.until) && typeof reason === "string" ? { until: v.until, reason } : null;
}
// Guest ticket capability: 64 hex characters, only ever sent in a POST body.
export const isTicketToken = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
