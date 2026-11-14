import { isUuid } from "@/lib/checkout-selection";

export type CheckoutAttempt = { contextId: string; key: string };

const recovery = "Unable to safely recover this checkout. Check your order history before trying again; do not start another checkout if payment may have completed.";

function storageKey(eventId: string): string {
  if (!isUuid(eventId)) throw new Error(recovery);
  return `nod:checkout-attempt:${eventId.toLowerCase()}`;
}

function readAttempt(storage: Storage, name: string): CheckoutAttempt | null {
  const raw = storage.getItem(name);
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (!value || !isUuid(value.contextId) || !isUuid(value.key) ||
      Object.keys(value).length !== 2) throw new Error(recovery);
  return { contextId: value.contextId, key: value.key };
}

export async function getCheckoutAttempt(eventId: string): Promise<CheckoutAttempt> {
  try {
    const name = storageKey(eventId);
    const storage = window.sessionStorage;
    const existing = readAttempt(storage, name);
    if (existing) return existing;
    const response = await fetch("/api/orders/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    const result = await response.json();
    if (!response.ok || result.success !== true || !isUuid(result.contextId)) throw new Error(recovery);
    const key = crypto.randomUUID();
    if (!isUuid(key)) throw new Error(recovery);
    const attempt = { contextId: result.contextId, key };
    storage.setItem(name, JSON.stringify(attempt));
    const saved = readAttempt(storage, name);
    if (!saved || saved.contextId !== attempt.contextId || saved.key !== attempt.key) throw new Error(recovery);
    return attempt;
  } catch {
    throw new Error(recovery);
  }
}

// Never discard another attempt if session storage changed while awaiting I/O.
export function clearCheckoutAttempt(eventId: string, attempt: CheckoutAttempt): void {
  try {
    const name = storageKey(eventId);
    const storage = window.sessionStorage;
    const current = readAttempt(storage, name);
    if (current?.contextId === attempt.contextId && current.key === attempt.key) {
      storage.removeItem(name);
      if (storage.getItem(name) !== null) throw new Error(recovery);
    }
  } catch {
    throw new Error(recovery);
  }
}
