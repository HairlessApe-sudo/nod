export const MAX_TICKETS_PER_TYPE = 20;
export const MAX_TICKETS_PER_ORDER = 20;

export type CheckoutSelection = {
  ticketTypeId: string;
  quantity: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID.test(value);
}

export function parseCheckoutItems(value: unknown): CheckoutSelection[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TICKETS_PER_ORDER) return null;
  const ids = new Set<string>();
  const items: CheckoutSelection[] = [];
  let total = 0;
  for (const item of value) {
    if (item === null || typeof item !== "object" ||
      !isUuid(item.ticketTypeId) || typeof item.quantity !== "number" ||
      !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_TICKETS_PER_TYPE) return null;
    const comparisonId = item.ticketTypeId.toLowerCase();
    if (ids.has(comparisonId)) return null;
    ids.add(comparisonId);
    total += item.quantity;
    if (total > MAX_TICKETS_PER_ORDER) return null;
    items.push({ ticketTypeId: item.ticketTypeId, quantity: item.quantity });
  }
  return items;
}

export function parseCheckoutQuery(value: unknown): CheckoutSelection[] | null {
  // Bound allocation before splitting untrusted URL input.
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  const parts = value.split(",");
  if (parts.length > MAX_TICKETS_PER_ORDER) return null;
  const items: CheckoutSelection[] = [];
  for (const part of parts) {
    const fields = part.split(":");
    if (fields.length !== 2 || !isUuid(fields[0]) || !/^[1-9]/.test(fields[1]) || /[^0-9]/.test(fields[1])) return null;
    items.push({ ticketTypeId: fields[0], quantity: Number(fields[1]) });
  }
  return parseCheckoutItems(items);
}
