import { isUuid } from "@/lib/checkout-selection";
export type DraftResult = {
  success: true; orderId: string; orderNumber: number; subtotalCents: number; totalCents: number;
  status: string; reservationState: string; reservationExpiresAt: string; replayed: boolean;
};
export function normalizeDraftResult(value: unknown): DraftResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.success !== true || !isUuid(row.orderId)
    || typeof row.orderNumber !== "number" || !Number.isSafeInteger(row.orderNumber) || row.orderNumber < 1
    || typeof row.subtotalCents !== "number" || !Number.isSafeInteger(row.subtotalCents) || row.subtotalCents < 0 || row.subtotalCents > 2147483647
    || typeof row.totalCents !== "number" || !Number.isSafeInteger(row.totalCents) || row.totalCents < 0 || row.totalCents > 2147483647
    || typeof row.status !== "string" || !["pending", "paid", "cancelled", "refunded", "expired", "failed"].includes(row.status)
    || typeof row.reservationState !== "string" || !["active", "expired", "committed", "released", "payment_review"].includes(row.reservationState)
    || typeof row.reservationExpiresAt !== "string" || !Number.isFinite(Date.parse(row.reservationExpiresAt)) || typeof row.replayed !== "boolean") return null;
  if (row.reservationState === "active" && row.status !== "pending") return null;
  if (row.reservationState === "committed" && !["paid", "refunded"].includes(row.status)) return null;
  if (row.reservationState === "payment_review" && row.status !== "paid") return null;
  return { success: true, orderId: row.orderId, orderNumber: row.orderNumber, subtotalCents: row.subtotalCents,
    totalCents: row.totalCents, status: row.status, reservationState: row.reservationState,
    reservationExpiresAt: row.reservationExpiresAt, replayed: row.replayed };
}
export function checkoutReservationSeconds(): number {
  const raw = process.env.CHECKOUT_RESERVATION_SECONDS;
  if (raw === undefined) return 900;
  const seconds = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isInteger(seconds) || seconds < 60 || seconds > 1800) throw new Error("Checkout configuration unavailable");
  return seconds;
}
