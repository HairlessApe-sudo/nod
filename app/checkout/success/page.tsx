import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkoutCookieName, verifyCheckoutAccess } from "@/lib/checkout-access";
import { isUuid } from "@/lib/checkout-selection";

export const dynamic = "force-dynamic";
type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function CheckoutSuccessPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const orderId = params.order;
  // Retire old token-bearing success URLs. Never reflect their values into HTML,
  // navigation or the cleaned URL; the first incoming legacy URL is unavoidable.
  if (Object.keys(params).some(key => key !== "order")) {
    redirect(isUuid(orderId) ? `/checkout/success?order=${encodeURIComponent(orderId)}` : "/checkout/success");
  }
  let summary: { orderNumber: number; totalCents: number; needsReview: boolean } | null = null;
  try {
    if (isUuid(orderId)) {
      const store = await cookies();
      if (verifyCheckoutAccess(orderId, store.get(checkoutCookieName(orderId))?.value)) {
        const { data, error } = await supabaseAdmin.from("orders")
          .select("id, status, order_number, total_cents, currency, inventory_state")
          .eq("id", orderId).eq("status", "paid").maybeSingle();
        if (!error && data?.id === orderId && data.status === "paid" && data.currency === "EUR"
          && ["committed", "payment_review"].includes(data.inventory_state)
          && Number.isSafeInteger(data.order_number) && data.order_number > 0
          && Number.isSafeInteger(data.total_cents) && data.total_cents >= 0) {
          summary = { orderNumber: data.order_number, totalCents: data.total_cents, needsReview: data.inventory_state === "payment_review" };
        }
      }
    }
  } catch { /* All unavailable/unauthorized/provider failures share one safe state. */ }
  return <main className="visitor-container py-12 sm:py-16">
    <div className="mx-auto max-w-2xl">
      <h1 className="text-4xl font-semibold">{summary ? summary.needsReview ? "Payment requires review" : "Order confirmed" : "Order unavailable"}</h1>
      {summary ? <>
        <dl className="mt-8 space-y-4 rounded-xl border border-zinc-700 p-6">
          <div className="flex flex-wrap justify-between gap-3"><dt>Order</dt><dd>#{summary.orderNumber}</dd></div>
          <div className="flex flex-wrap justify-between gap-3"><dt>Total</dt><dd>€{(summary.totalCents / 100).toFixed(2)}</dd></div>
        </dl>
        <p className="mt-6 leading-7 text-zinc-300">{summary.needsReview
          ? "Payment was received but tickets have not been fulfilled. Do not pay again. Organizer review is required."
          : "Check your confirmation email for ticket claim links. This page does not display personal details or claim tokens."}</p>
      </> : <p className="mt-6 leading-7 text-zinc-300">This confirmation is unavailable or this browser cannot verify access. Use the browser that completed checkout, check your confirmation email, or open your account for your tickets.</p>}
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/account" prefetch={false} className="visitor-button">My account</Link>
        <Link href="/" prefetch={false} className="visitor-button visitor-button-secondary">Return to NOD</Link>
      </div>
    </div>
  </main>;
}
