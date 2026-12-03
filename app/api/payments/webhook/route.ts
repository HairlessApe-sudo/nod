
import { onlinePaymentsAvailable } from "@/lib/payment-config";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { decimalStringToCents } from "@/lib/money";
import {
  encryptClaimEmailPayload,
  generateTicketClaimData,
} from "@/lib/ticket-claims";

const MOLLIE_API_URL = "https://api.mollie.com/v2/payments";

type MolliePayment = {
  id: string;
  status: string;
  method?: string;
  amount: {
    currency: string;
    value: string;
  };
  paidAt?: string;
  metadata?: {
    order_id?: string;
    order_number?: string;
  };
};

type FulfilledTicket = {
  ticket_id: string;
  ticket_number: number;
  order_holder_id: string;
  claim_token_expires_at: string | null;
  newly_created: boolean;
};

// Exact decimal parsing: never derive authoritative amounts through floating point.
function centsFromMollieValue(value: unknown): number {
  return decimalStringToCents(value) ?? Number.NaN;
}

export async function POST(request: NextRequest) {
  try {
    // Provider callbacks are processed only when Mollie payments are configured and activated.
    if (!onlinePaymentsAvailable()) return NextResponse.json(
      { error: "Online payments are not active." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
    const mollieApiKey = process.env.MOLLIE_API_KEY;

    if (!mollieApiKey) {
      throw new Error("Missing MOLLIE_API_KEY");
    }

    const formData = await request.formData();
    const paymentId = String(formData.get("id") ?? "").trim();

    if (!paymentId) {
      return new NextResponse("Missing payment ID", {
        status: 400,
      });
    }

    // Verify the payment directly with Mollie.
    const mollieResponse = await fetch(
      `${MOLLIE_API_URL}/${encodeURIComponent(paymentId)}`,
      {
        headers: {
          Authorization: `Bearer ${mollieApiKey}`,
          Accept: "application/json",
        },
        cache: "no-store",
      }
    );

    if (!mollieResponse.ok) {
      console.error(
        "Unable to retrieve Mollie payment:",
        await mollieResponse.text()
      );

      return new NextResponse("Unable to verify payment", {
        status: 502,
      });
    }

    const payment =
      (await mollieResponse.json()) as MolliePayment;

    const orderId = payment.metadata?.order_id;

    if (!orderId) {
      console.error(
        "Mollie payment has no NOD order ID:",
        paymentId
      );

      return new NextResponse("Payment has no order reference", {
        status: 400,
      });
    }

    const { data: order, error: orderError } =
      await supabaseAdmin
        .from("orders")
        .select(
          "id, order_number, status, total_cents, customer_email, mollie_payment_id"
        )
        .eq("id", orderId)
        .maybeSingle();

    if (orderError) {
      throw new Error(
        `Unable to retrieve order: ${orderError.message}`
      );
    }

    if (!order) {
      console.error("NOD order not found:", orderId);

      return new NextResponse("Order not found", {
        status: 404,
      });
    }

    const amountCents = centsFromMollieValue(
      payment.amount.value
    );

    if (
      payment.amount.currency !== "EUR" ||
      !Number.isFinite(amountCents) ||
      amountCents <= 0
    ) {
      console.error(
        "Invalid Mollie payment amount or currency",
        {
          orderId: order.id,
          currency: payment.amount.currency,
          amount: payment.amount.value,
        }
      );

      return new NextResponse(
        "Invalid payment amount or currency",
        { status: 400 }
      );
    }

    // Non-successful payments are recorded, but never issue tickets.
    if (payment.status !== "paid") {
      const statusMap: Record<string, string> = {
        open: "pending",
        pending: "pending",
        authorized: "pending",
        failed: "failed",
        canceled: "cancelled",
        expired: "cancelled",
      };

      const localStatus =
        statusMap[payment.status] ?? "pending";

      const {
        data: existingPayment,
        error: existingPaymentError,
      } = await supabaseAdmin
        .from("payments")
        .select("id, status")
        .eq("provider_payment_id", payment.id)
        .maybeSingle();

      if (existingPaymentError) {
        throw new Error(
          `Unable to check existing payment: ${existingPaymentError.message}`
        );
      }

      // Never downgrade a payment already recorded as successful.
      if (existingPayment?.status === "paid") {
        return new NextResponse("OK", { status: 200 });
      }

      const { error: paymentError } = await supabaseAdmin
        .from("payments")
        .upsert(
          {
            order_id: order.id,
            provider: "mollie",
            method: payment.method ?? null,
            provider_payment_id: payment.id,
            amount_cents: amountCents,
            provider_fee_cents: 0,
            customer_fee_cents: 0,
            status: localStatus,
            paid_at: null,
            metadata: payment,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "provider_payment_id" }
        );

      if (paymentError) {
        throw new Error(
          `Unable to record payment: ${paymentError.message}`
        );
      }

      return new NextResponse("OK", { status: 200 });
    }

    // Verify the amount before allowing fulfillment.
    if (amountCents !== order.total_cents) {
      console.error("PAYMENT AMOUNT MISMATCH", {
        orderId: order.id,
        expected: order.total_cents,
        received: amountCents,
      });

      return new NextResponse("Payment amount mismatch", {
        status: 400,
      });
    }

    if (!["pending", "paid"].includes(order.status)) {
      console.error(
        "Cannot fulfill order from current status",
        {
          orderId: order.id,
          status: order.status,
        }
      );

      return new NextResponse("Order cannot be fulfilled", {
        status: 409,
      });
    }

    const { data: holders, error: holdersError } =
      await supabaseAdmin
        .from("order_holders")
        .select("id")
        .eq("order_id", order.id);

    if (holdersError) {
      throw new Error(
        `Unable to retrieve order holders: ${holdersError.message}`
      );
    }

    if (!holders?.length) {
      throw new Error("Paid order has no ticket holders.");
    }

    // Find holders whose tickets have not yet been created.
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
        `Unable to retrieve existing tickets: ${ticketsError.message}`
      );
    }

    const existingHolderIds = new Set(
      (existingTickets ?? []).map(
        (ticket) => ticket.order_holder_id
      )
    );

    // Generate claim data only for holders still needing tickets.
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

    // Encrypt claim links for the email outbox.
    // No email payload is needed when all tickets already exist.
    const encryptedPayload =
      claims.length > 0
        ? encryptClaimEmailPayload({
            orderId: order.id,
            orderNumber: Number(order.order_number),
            recipientEmail: order.customer_email,
            tickets: claims.map((claim) => {
              const generatedClaim = claimsByHolder.get(
                claim.holderId
              );

              if (!generatedClaim) {
                throw new Error(
                  `Missing claim data for holder ${claim.holderId}.`
                );
              }

              return {
                orderHolderId: claim.holderId,
                token: generatedClaim.token,
                expiresAt: claim.expiresAt,
              };
            }),
          })
        : null;

    // Atomically record payment, fulfil tickets and queue the email.
    const {
      data: tickets,
      error: fulfillmentError,
    } = await supabaseAdmin.rpc(
      "fulfill_paid_order_with_email",
      {
        p_order_id: order.id,
        p_provider: "mollie",
        p_provider_payment_id: payment.id,
        p_method: payment.method ?? null,
        p_amount_cents: amountCents,
        p_provider_fee_cents: 0,
        p_customer_fee_cents: 0,
        p_payment_metadata: payment,
        p_paid_at: payment.paidAt ?? new Date().toISOString(),
        p_claims: claims,
        p_encrypted_payload:
          encryptedPayload?.encryptedPayload ?? null,
        p_encryption_key_version:
          encryptedPayload?.keyVersion ?? 1,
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

    console.info("Mollie order fulfillment completed", {
      orderId: order.id,
      orderNumber: order.order_number,
      ticketCount: fulfilledTickets.length,
      newlyCreatedCount: fulfilledTickets.filter(
        (ticket) => ticket.newly_created
      ).length,
      emailQueued: claims.length > 0,
    });

    return new NextResponse("OK", { status: 200 });
  } catch (error) {
    console.error("Mollie webhook error:", error);

    return new NextResponse("Webhook processing failed", {
      status: 500,
    });
  }
}
