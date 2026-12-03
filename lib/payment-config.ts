// Payment and email activation, separate from NODE_ENV. Missing or inconsistent configuration
// always resolves to "disabled" (fail closed). No secret values are ever returned.
type Env = Record<string, string | undefined>;

export type PaymentMode =
  | { mode: "disabled"; reason: "not_configured" | "test_key_in_production" | "live_not_activated" | "invalid_key" }
  | { mode: "mollie_test" }
  | { mode: "mollie_live" };

export const isHostedProduction = (env: Env = process.env) => env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && !env.VERCEL_ENV);

export function paymentMode(env: Env = process.env): PaymentMode {
  if (env.PAYMENT_PROVIDER !== "mollie") return { mode: "disabled", reason: "not_configured" };
  const key = env.MOLLIE_API_KEY ?? "";
  if (/^test_[A-Za-z0-9]{20,}$/.test(key)) {
    // Test credentials can never take orders on the production deployment.
    return isHostedProduction(env) ? { mode: "disabled", reason: "test_key_in_production" } : { mode: "mollie_test" };
  }
  if (/^live_[A-Za-z0-9]{20,}$/.test(key)) {
    // Live sales require an explicit, separate owner activation flag on the production deployment.
    return isHostedProduction(env) && env.NOD_LIVE_PAYMENTS_ENABLED === "true" ? { mode: "mollie_live" } : { mode: "disabled", reason: "live_not_activated" };
  }
  return { mode: "disabled", reason: key ? "invalid_key" : "not_configured" };
}

export const onlinePaymentsAvailable = (env: Env = process.env) => paymentMode(env).mode !== "disabled";

// Real email is sent only when explicitly enabled AND the SMTP account is configured.
// (lib/mailer.ts validates the full SMTP configuration again before any connection.)
export function emailDeliveryEnabled(env: Env = process.env): boolean {
  return env.NOD_EMAIL_DELIVERY === "enabled" && !!env.NOD_SMTP_HOST && !!env.NOD_SMTP_USER && !!env.NOD_SMTP_PASSWORD;
}
