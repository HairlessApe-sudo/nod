import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkoutCookieName, verifyCheckoutAccess } from "@/lib/checkout-access";
import { isUuid } from "@/lib/checkout-selection";
import { CHECKOUT_RESPONSE_HEADERS, developmentPaymentRequestAllowed, readCheckoutBody } from "@/lib/checkout-security";
import {
  encryptClaimEmailPayload,
  generateTicketClaimData,
} from "@/lib/ticket-claims";

type FulfilledTicket = {
  ticket_id: string;
  ticket_number: number;
  order_holder_id: string;
  claim_token_expires_at: string | null;
  newly_created: boolean;
};

export const runtime = "nodejs";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CHECKOUT_RESPONSE_HEADERS });

export async function POST(request: NextRequest) {
  try {
    if (!developmentPaymentRequestAllowed(request)) {
      return json({ error: "Development payments are disabled." }, 403);
    }

    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); }
    catch { return json({ error: "Invalid checkout input." }, 400); }
    const orderId = body.orderId;

    if (!isUuid(orderId)) return json({ error: "Invalid checkout input." }, 400);
    if (!verifyCheckoutAccess(orderId, request.cookies.get(checkoutCookieName(orderId))?.value)) {
      return json({ error: "Order unavailable." }, 404);
    }

    const { data: order, error: orderError } =
      await supabaseAdmin
        .from("orders")
        .select(
          "id, order_number, status, total_cents, customer_email, expires_at"
        )
        .eq("id", orderId)
        .maybeSingle();

    if (orderError) {
      throw new Error(
        `Unable to load order: ${orderError.message}`
      );
    }

    if (!order || order.id !== orderId) {
      return json({ error: "Order unavailable." }, 404);
    }

    if (!["pending", "paid"].includes(order.status)) {
      return json({ error: "Order unavailable." }, 409);
    }
    if (order.status === "pending" && order.expires_at !== null
      && (!Number.isFinite(Date.parse(order.expires_at)) || Date.parse(order.expires_at) <= Date.now())) {
      return json({ error: "Order unavailable." }, 409);
    }

    const recipientEmail = order.customer_email?.trim();

    if (!recipientEmail) {
      throw new Error(
        "The order has no buyer email address."
      );
    }

    const { data: holders, error: holdersError } =
      await supabaseAdmin
        .from("order_holders")
        .select("id, first_name, last_name")
        .eq("order_id", order.id);

    if (holdersError) {
      throw new Error(
        `Unable to load order holders: ${holdersError.message}`
      );
    }

    if (!holders?.length) {
      throw new Error("The order has no ticket holders.");
    }

    const { data: existingTickets, error: ticketsError } =
      await supabaseAdmin
        .from("tickets")
        .select("order_holder_id")
        .in(
          "order_holder_id",
          holders.map((holder) => holder.id)
        );

    if (ticketsError) {
      throw new Error(
        `Unable to load existing tickets: ${ticketsError.message}`
      );
    }

    const existingHolderIds = new Set(
      (existingTickets ?? []).map(
        (ticket) => ticket.order_holder_id
      )
    );

    const claimsByHolder = new Map<
      string,
      ReturnType<typeof generateTicketClaimData>
    >();

    const claims = holders
      .filter((holder) => !existingHolderIds.has(holder.id))
      .map((holder) => {
        const claim = generateTicketClaimData();

        claimsByHolder.set(holder.id, claim);

        return {
          holderId: holder.id,
          tokenHash: claim.tokenHash,
          createdAt: claim.createdAt,
          expiresAt: claim.expiresAt,
        };
      });

    let encryptedPayload: string | null = null;
    let encryptionKeyVersion: number | null = null;

    if (claims.length > 0) {
      const encrypted = encryptClaimEmailPayload({
        orderId: order.id,
        orderNumber: Number(order.order_number),
        recipientEmail,
        tickets: claims.map((claim) => ({
          orderHolderId: claim.holderId,
          token: claimsByHolder.get(claim.holderId)!.token,
          expiresAt: claim.expiresAt,
        })),
      });

      encryptedPayload = encrypted.encryptedPayload;
      encryptionKeyVersion = encrypted.keyVersion;
    }

    const paidAt = new Date().toISOString();
    const paymentId = `dev_${order.id}`;

    const {
      data: tickets,
      error: fulfillmentError,
    } = await supabaseAdmin.rpc(
      "fulfill_paid_order_with_email",
      {
        p_order_id: order.id,
        p_provider: "development",
        p_provider_payment_id: paymentId,
        p_method: "test",
        p_amount_cents: order.total_cents,
        p_provider_fee_cents: 0,
        p_customer_fee_cents: 0,
        p_payment_metadata: {
          development: true,
          note: "Development payment. No real money was processed.",
        },
        p_paid_at: paidAt,
        p_claims: claims,
        p_encrypted_payload: encryptedPayload,
        p_encryption_key_version: encryptionKeyVersion,
      }
    );

    if (fulfillmentError) {
      throw new Error(
        `Unable to fulfill order: ${fulfillmentError.message}`
      );
    }

    if (!tickets?.length) {
      throw new Error(
        "Fulfillment completed without returning any tickets."
      );
    }

    const fulfilledTickets =
      tickets as FulfilledTicket[];

    return json({
      success: true,
      development: true,
      orderId: order.id,
      orderNumber: order.order_number,
      ticketCount: fulfilledTickets.length,
      emailQueued: claims.length > 0,

    });
  } catch {
    return json({ error: "Unable to complete development checkout." }, 500);
  }
}