"use client";

import { useState } from "react";
import TicketHolderList, {
  type TicketHolder,
} from "@/components/TicketHolderList";

type CheckoutItem = {
  ticketTypeId: string;
  name: string;
  priceCents: number;
  quantity: number;
  cateringIncluded: boolean;
};

type Props = {
  eventId: string;
  items: CheckoutItem[];
  totalQuantity: number;
  subtotalCents: number;
};

export default function CheckoutForm({
  eventId,
  items,
  totalQuantity,
  subtotalCents,
}: Props) {
  const [customerEmail, setCustomerEmail] =
    useState("");

  const [customerPhone, setCustomerPhone] =
    useState("");

  const [holders, setHolders] = useState<
    TicketHolder[]
  >([]);

  const [submitting, setSubmitting] =
    useState(false);

  const [error, setError] = useState<string | null>(
    null
  );

  async function submitOrder(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    setError(null);
    setSubmitting(true);

    try {
      if (!customerEmail.trim()) {
        throw new Error(
          "A purchaser email address is required."
        );
      }

      if (holders.length !== totalQuantity) {
        throw new Error(
          "Please provide details for every player."
        );
      }

      // --------------------------------------------------
      // Create pending order
      // --------------------------------------------------

      const response = await fetch(
        "/api/orders/draft",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            eventId,
            customerEmail,
            customerPhone,
            items,
            holders,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error ||
            "Unable to create your order."
        );
      }

      // --------------------------------------------------
      // Development payment
      //
      // This simulates a successful payment.
      // In production this will be replaced by the
      // Mollie checkout flow.
      // --------------------------------------------------

      const paymentResponse = await fetch(
        "/api/payments/development",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            orderId: result.orderId,
          }),
        }
      );

      const paymentResult =
        await paymentResponse.json();

      if (!paymentResponse.ok) {
        throw new Error(
          paymentResult.error ||
            "Unable to complete development payment."
        );
      }

      // --------------------------------------------------
      // Development payment succeeded.
      //
      // The API has already:
      // - marked the order as paid
      // - recorded the payment
      // - fulfilled the order
      // - created the ticket
      // - generated the claim token
      // --------------------------------------------------

      const claimToken =
        paymentResult.tickets?.[0]?.claimToken;

      const claimExpiresAt =
        paymentResult.tickets?.[0]?.claimExpiresAt;

      const successParams =
        new URLSearchParams({
          order: paymentResult.orderId,
        });

      if (claimToken) {
        successParams.set(
          "claim",
          claimToken
        );
      }

      if (claimExpiresAt) {
        successParams.set(
          "claimExpiresAt",
          claimExpiresAt
        );
      }

      window.location.href =
        `/checkout/success?${successParams.toString()}`;
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={submitOrder}
      className="space-y-10"
    >
      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-8">
        <h2 className="text-2xl font-bold">
          Purchaser
        </h2>

        <p className="mt-2 text-gray-400">
          This is the person responsible for the
          order and payment.
        </p>

        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <div>
            <label className="mb-2 block text-sm font-medium">
              Email *
            </label>

            <input
              type="email"
              required
              value={customerEmail}
              onChange={(event) =>
                setCustomerEmail(event.target.value)
              }
              className="w-full rounded-lg bg-white px-4 py-3 text-black outline-none"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-medium">
              Phone
            </label>

            <input
              type="tel"
              value={customerPhone}
              onChange={(event) =>
                setCustomerPhone(event.target.value)
              }
              className="w-full rounded-lg bg-white px-4 py-3 text-black outline-none"
              placeholder="06..."
            />
          </div>
        </div>
      </section>

      <TicketHolderList
        quantity={totalQuantity}
        onChange={setHolders}
      />

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-8">
        <h2 className="text-2xl font-bold">
          Order summary
        </h2>

        <div className="mt-6 space-y-3">
          {items.map((item) => (
            <div
              key={item.ticketTypeId}
              className="flex justify-between gap-4 text-gray-300"
            >
              <span>
                {item.quantity} × {item.name}
              </span>

              <span>
                €
                {(
                  (item.priceCents *
                    item.quantity) /
                  100
                ).toFixed(2)}
              </span>
            </div>
          ))}

          <div className="border-t border-white/10 pt-4">
            <div className="flex justify-between text-xl font-bold">
              <span>Subtotal</span>

              <span>
                €{(subtotalCents / 100).toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-red-300">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-xl bg-white px-6 py-4 text-lg font-bold text-black transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting
          ? "Creating order..."
          : "Continue to payment"}
      </button>
    </form>
  );
}