// Europe/Amsterdam presentation helpers. Timestamps are stored as absolute instants (timestamptz);
// these helpers only convert for display and for <input type="datetime-local"> editing.
export const NOD_TIME_ZONE = "Europe/Amsterdam";

function offsetMinutes(utcMs: number, timeZone = NOD_TIME_ZONE): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - utcMs) / 60000);
}

// "2026-12-05T14:00" (Amsterdam wall clock) -> "2026-12-05T14:00:00+01:00". Null for invalid input.
// For the skipped spring-forward hour the later offset is used; for the repeated autumn hour, the first.
export function amsterdamLocalToIso(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const probe = new Date(wall);
  if (probe.getUTCMonth() !== +m[2] - 1 || probe.getUTCDate() !== +m[3]) return null;
  let utc = wall - offsetMinutes(wall) * 60000;
  utc = wall - offsetMinutes(utc) * 60000;
  const off = offsetMinutes(utc);
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return `${local}:00${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

// ISO instant -> "2026-12-05T14:00" Amsterdam wall clock, for datetime-local inputs.
export function isoToAmsterdamLocal(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const local = new Date(ms + offsetMinutes(ms) * 60000);
  return local.toISOString().slice(0, 16);
}

const dateTime = new Intl.DateTimeFormat("nl-NL", { timeZone: NOD_TIME_ZONE, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const timeOnly = new Intl.DateTimeFormat("nl-NL", { timeZone: NOD_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
const dayOnly = new Intl.DateTimeFormat("nl-NL", { timeZone: NOD_TIME_ZONE, weekday: "long", day: "numeric", month: "long" });
const valid = (iso: unknown): iso is string => typeof iso === "string" && Number.isFinite(Date.parse(iso));
export const formatDateTime = (iso: unknown) => (valid(iso) ? dateTime.format(new Date(iso)) : "—");
export const formatTime = (iso: unknown) => (valid(iso) ? timeOnly.format(new Date(iso)) : "—");
export const formatDay = (iso: unknown) => (valid(iso) ? dayOnly.format(new Date(iso)) : "—");
