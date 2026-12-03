import { isHostedProduction, onlinePaymentsAvailable } from "@/lib/payment-config";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isUuid, parseCheckoutItems } from "@/lib/checkout-selection";
import { assertCheckoutAccessConfigured, createCheckoutAccess } from "@/lib/checkout-access";
import { checkoutContextCookieName, checkoutRequestHashes, verifyCheckoutContext } from "@/lib/checkout-context";
import { checkoutReservationSeconds, normalizeDraftResult } from "@/lib/checkout-draft-contract";
import { CHECKOUT_RESPONSE_HEADERS, readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";

export const runtime = "nodejs";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CHECKOUT_RESPONSE_HEADERS });
function boundedText(value: unknown, max: number, required = false): string | null {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > max || /[\u0000-\u001f\u007f]/.test(text) || (required && !text) ? null : text;
}
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function POST(request: NextRequest) {
  try {
    // No reservations (which hold capacity) unless a payment can actually follow.
    if (isHostedProduction() && !onlinePaymentsAvailable()) return json({ error: "Online ticket sales are not open yet." }, 503);
    if (!sameOriginCheckoutRequest(request)) return json({ error: "Checkout request denied." }, 403);
    const contextId = request.headers.get("X-Checkout-Context");
    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (!isUuid(contextId) || !isUuid(idempotencyKey)) return json({ error: "Invalid checkout context." }, 400);
    try { assertCheckoutAccessConfigured(); }
    catch { return json({ error: "Checkout is temporarily unavailable." }, 503); }
    const scope = verifyCheckoutContext(contextId, request.cookies.get(checkoutContextCookieName(contextId))?.value);
    if (!scope) return json({ error: "Checkout access expired or unavailable. Check your account before starting another order." }, 401);
    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); }
    catch { return json({ error: "Invalid checkout input." }, 400); }
    const eventId = body.eventId;
    const items = parseCheckoutItems(body.items);
    const customerName = boundedText(body.customerName, 160, true);
    const email = boundedText(body.customerEmail, 254, true);
    const customerPhone = boundedText(body.customerPhone, 32);
    if (!isUuid(eventId) || !items || !customerName || !email || !validEmail(email) || customerPhone === null) return json({ error: "Invalid checkout input." }, 400);
    const customerEmail = email.toLowerCase();
    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
    if (!Array.isArray(body.holders) || body.holders.length !== totalQuantity) return json({ error: "Invalid player details." }, 400);
    const holders = [];
    for (const raw of body.holders) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return json({ error: "Invalid player details." }, 400);
      const firstName = boundedText(raw.firstName, 128, true);
      const lastName = boundedText(raw.lastName, 128, true);
      const holderEmail = boundedText(raw.email, 254);
      const phone = boundedText(raw.phone, 32);
      const dietaryRequirements = boundedText(raw.dietaryRequirements, 1000);
      if (!firstName || !lastName || holderEmail === null || (holderEmail && !validEmail(holderEmail)) || phone === null || dietaryRequirements === null
        || (raw.isPurchaser !== undefined && typeof raw.isPurchaser !== "boolean")) return json({ error: "Invalid player details." }, 400);
      holders.push({ firstName, lastName, email: holderEmail.toLowerCase(), phone,
        dietaryRequirements: dietaryRequirements || "No restrictions", isPurchaser: raw.isPurchaser === true });
    }
    const payload = { eventId, customerName, customerEmail, customerPhone, items, holders };
    // UUID spelling does not change logical identity. Holder and category order
    // DOES affect allocation and remains part of the immutable payload digest.
    const hashes = checkoutRequestHashes(scope, idempotencyKey, { ...payload,
      eventId: eventId.toLowerCase(), items: items.map(item => ({ ...item, ticketTypeId: item.ticketTypeId.toLowerCase() })) });
    const { data, error } = await supabaseAdmin.rpc("create_checkout_draft", {
      p_scope_hash: hashes.scopeHash, p_key_hash: hashes.keyHash, p_payload_hash: hashes.payloadHash,
      p_request: payload, p_reservation_seconds: checkoutReservationSeconds(),
    });
    if (error) {
      if (error.code === "NOD90") return json({ error: "Invalid checkout input." }, 400);
      if (error.code === "NOD91") return json({ error: "The selected tickets are unavailable." }, 409);
      if (error.code === "NOD92") return json({ error: "This checkout attempt already has different details. Retry the original details; do not submit another payment." }, 409);
      if (error.code === "NOD93") return json({ error: "Checkout recovery has expired. Check your account before starting another order." }, 409);
      return json({ error: "Checkout is temporarily unavailable." }, 503);
    }
    const result = normalizeDraftResult(data);
    if (!result) return json({ error: "Checkout is temporarily unavailable." }, 503);
    const response = json(result);
    // Same authorized retry recovers the original order and a fresh 24h receipt,
    // even if the first committed transaction's HTTP response was lost.
    const access = createCheckoutAccess(result.orderId);
    response.cookies.set(access.name, access.value, access.options);
    return response;
  } catch {
    // Missing RPC, network ambiguity or configuration errors never fall back to
    // the old multi-insert path, log PII or reveal idempotency/context material.
    return json({ error: "Checkout is temporarily unavailable." }, 503);
  }
}
