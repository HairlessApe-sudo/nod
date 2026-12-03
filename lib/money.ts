// Exact money handling. Authoritative amounts are integer minor units (cents);
// never parse provider decimal strings with floating point.

// Parse a provider decimal amount such as Mollie's "12.50" into integer cents.
// Requires exactly two decimals (Mollie's documented EUR format); returns null otherwise.
export function decimalStringToCents(value: unknown): number | null {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,8})\.[0-9]{2}$/.test(value)) return null;
  const [whole, fraction] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction);
  return Number.isSafeInteger(cents) && cents <= 2147483647 ? cents : null;
}

// Format integer cents as a provider decimal string ("1250" -> "12.50").
export function centsToDecimalString(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Invalid amount");
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

const euro = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" });
export const formatEuro = (cents: number) => (Number.isSafeInteger(cents) ? euro.format(cents / 100) : "—");

// Organiser input: "15", "15.5", "15,50" or "1.234,50"-free plain amounts -> integer cents, exactly (no floating point).
// Returns null for anything else (negative, more than two decimals, thousands separators, above int4).
export function euroInputToCents(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(0|[1-9][0-9]{0,7})(?:[.,]([0-9]{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 2147483647 ? cents : null;
}
