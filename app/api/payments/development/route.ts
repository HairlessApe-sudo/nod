import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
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

export async function POST(request: NextRequest) {
  try {
    if (process.env.PAYMENT_PROVIDER !== "development") {
      return NextResponse.json(
        { error: "Development payments are disabled." },
        { status: 403 }
      );
    }

    const body = await request.json();
    const orderId = String(body.orderId ?? "").trim();

    if (!orderId) {
      return NextResponse.json(
        { error: "Missing order ID." },
        { status: 400 }
      );
    }

    const { data: order, error: orderError } =
      await supabaseAdmin
        .from("orders")
        .select(
          "id, order_number, status, total_cents, customer_email"
        )
        .eq("id", orderId)
        .maybeSingle();

    if (orderError) {
      throw new Error(
        `Unable to load order: ${orderError.message}`
      );
    }

    if (!order) {
      return NextResponse.json(
        { error: "Order not found." },
        { status: 404 }
      );
    }

    if (!["pending", "paid"].includes(order.status)) {
      return NextResponse.json(
        {
          error:
            "This order cannot be fulfilled from its current status.",
        },
        { status: 409 }
      );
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

    return NextResponse.json({
      success: true,
      development: true,
      orderId: order.id,
      orderNumber: order.order_number,
      ticketCount: fulfilledTickets.length,
      emailQueued: claims.length > 0,
      tickets: fulfilledTickets.map((ticket) => {
        const claim = ticket.newly_created
          ? claimsByHolder.get(ticket.order_holder_id)
          : undefined;

        return {
          id: ticket.ticket_id,
          ticketNumber: ticket.ticket_number,
          claimToken: claim?.token,
          claimExpiresAt: claim
            ? ticket.claim_token_expires_at
            : undefined,
        };
      }),
    });
  } catch (error) {
    console.error("Development payment error:", error);

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unexpected error.",
      },
      { status: 500 }
    );
  }
}