"use client";

import { useRef, useState } from "react";
import { clearCheckoutAttempt, getCheckoutAttempt, type CheckoutAttempt } from "@/lib/checkout-attempt";
import { isUuid } from "@/lib/checkout-selection";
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
  developmentSimulationAllowed?: boolean;
};

export default function CheckoutForm({
  eventId,
  items,
  totalQuantity,
  subtotalCents,
  developmentSimulationAllowed = false,
}: Props) {
  const [customerName, setCustomerName] =
    useState("");

  const [customerEmail, setCustomerEmail] =
    useState("");

  const [customerPhone, setCustomerPhone] =
    useState("");

  const [holders, setHolders] = useState<
    TicketHolder[]
  >([]);

  const [submitting, setSubmitting] =
    useState(false);
  const submissionInFlight = useRef(false);
  const confirmedUnpaidExpired = useRef<CheckoutAttempt | null>(null);
  const [canStartNewCheckout, setCanStartNewCheckout] = useState(false);

  const [error, setError] = useState<string | null>(
    null
  );

  function startNewCheckout() {
    if (!developmentSimulationAllowed || submissionInFlight.current || !confirmedUnpaidExpired.current) return;
    try {
      clearCheckoutAttempt(eventId, confirmedUnpaidExpired.current);
      confirmedUnpaidExpired.current = null;
      setCanStartNewCheckout(false);
      setError(null);
    } catch {
      setError("Unable to clear this checkout safely. Check your order history and contact support before starting again.");
    }
  }

  async function submitOrder(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (!developmentSimulationAllowed || submissionInFlight.current) {
      return;
    }

    submissionInFlight.current = true;
    confirmedUnpaidExpired.current = null;
    setCanStartNewCheckout(false);
    setError(null);
    setSubmitting(true);
    let completed = false;

    try {
      if (!customerName.trim()) {
        throw new Error(
          "The purchaser's name is required."
        );
      }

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

      const attempt = await getCheckoutAttempt(eventId);
      const response = await fetch(
        "/api/orders/draft",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt.key,
            "X-Checkout-Context": attempt.contextId,
          },
          credentials: "same-origin",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          redirect: "error",
          body: JSON.stringify({
            eventId,
            customerName,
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

      // Only the normalized server projection may authorize payment or return.
      // Unknown/malformed states keep the scoped attempt for explicit recovery.
      if (result.success !== true || !isUuid(result.orderId) ||
          !Number.isSafeInteger(result.orderNumber) || result.orderNumber < 1 ||
          !Number.isSafeInteger(result.subtotalCents) || result.subtotalCents < 0 ||
          !Number.isSafeInteger(result.totalCents) || result.totalCents < 0 ||
          !["pending", "paid", "cancelled", "refunded", "expired", "failed"].includes(result.status) ||
          !["active", "expired", "committed", "released", "payment_review"].includes(result.reservationState) ||
          typeof result.reservationExpiresAt !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T/.test(result.reservationExpiresAt) ||
          !Number.isFinite(Date.parse(result.reservationExpiresAt)) ||
          typeof result.replayed !== "boolean") {
        throw new Error("Unable to verify this order's checkout state.");
      }

      function completeCheckout() {
        clearCheckoutAttempt(eventId, attempt);
        completed = true;
        // Receipt authorization stays in HttpOnly cookies; only the order UUID
        // belongs in the return URL. No ticket claim tokens are read here.
        const successParams = new URLSearchParams({ order: result.orderId });
        window.location.href = `/checkout/success?${successParams.toString()}`;
      }

      if (result.reservationState === "payment_review") {
        throw new Error("This payment requires manual review. Do not pay again. Check your order history and contact support.");
      }
      if (result.status === "paid" && result.reservationState === "committed") {
        completeCheckout();
        return;
      }
      if (result.status === "pending" &&
          (result.reservationState === "expired" || result.reservationState === "released")) {
        confirmedUnpaidExpired.current = attempt;
        setCanStartNewCheckout(true);
        throw new Error("This unpaid reservation has expired or been released. No payment was attempted. Check your order history before starting a new checkout.");
      }
      if (result.status !== "pending" || result.reservationState !== "active") {
        throw new Error("This order is not available for payment. Do not pay again; contact support if its status is unexpected.");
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

      if (!paymentResponse.ok || paymentResult.success !== true) {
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

      completeCheckout();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Something went wrong.";
      setError(`${message} Your checkout attempt is kept. Check your order history before trying again. Retry explicitly with the same details to recover an uncertain result; do not start another checkout if payment may have completed.`);
    } finally {
      // Keep queued callbacks blocked while a successful navigation is pending.
      if (!completed) {
        submissionInFlight.current = false;
        setSubmitting(false);
      }
    }
  }

  return (
    <form
      onSubmit={submitOrder}
      className="space-y-10"
    >
      {developmentSimulationAllowed ? (
        <p role="status" className="rounded-xl border border-zinc-500 p-4 text-amber-300">
          Development simulation only. No real payment is taken.
        </p>
      ) : (
        <p role="status" className="rounded-xl border border-zinc-500 p-4 text-zinc-300">
          Checkout unavailable: online ticket sales are not open yet, so nothing can be ordered or paid right now.
        </p>
      )}
      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-8">
        <h2 className="text-2xl font-bold">
          Purchaser
        </h2>

        <p className="mt-2 text-gray-400">
          This is the person responsible for the
          order and payment.
        </p>

        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="purchaser-name" className="mb-2 block text-sm font-medium">
              Name *
            </label>

            <input
              id="purchaser-name"
              type="text"
              required
              maxLength={160}
              autoComplete="name"
              value={customerName}
              onChange={(event) =>
                setCustomerName(event.target.value)
              }
              className="w-full rounded-lg bg-white px-4 py-3 text-black outline-none"
            />
          </div>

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


      {canStartNewCheckout && (
        <div className="rounded-xl border border-amber-500/30 p-4 text-amber-200">
          <p>Check your order history first. Starting a new checkout forgets this unpaid attempt and may create a separate order. Do not continue if payment might have completed.</p>
          <button type="button" disabled={submitting} onClick={startNewCheckout} className="mt-3 underline">
            I checked my order history — start a new checkout
          </button>
        </div>
      )}

      <button
        type="submit"
        disabled={!developmentSimulationAllowed || submitting}
        className="w-full rounded-xl bg-white px-6 py-4 text-lg font-bold text-black transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting
          ? "Simulating checkout (development only)..."
          : developmentSimulationAllowed
            ? "Simulate checkout (development only)"
            : "Checkout unavailable"}
      </button>
    </form>
  );
}