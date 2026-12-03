import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const cfg = () => loadTsModule('lib/payment-config.ts').module;
const TEST = 'test_' + 'a'.repeat(30), LIVE = 'live_' + 'b'.repeat(30);
const mode = env => cfg().paymentMode(env).mode;
const reason = env => cfg().paymentMode(env).reason;

test('payments are disabled unless Mollie is explicitly configured', () => {
  assert.equal(reason({}), 'not_configured');
  assert.equal(reason({ PAYMENT_PROVIDER: 'mollie' }), 'not_configured');
  assert.equal(reason({ PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: 'garbage' }), 'invalid_key');
  assert.equal(reason({ PAYMENT_PROVIDER: 'development', MOLLIE_API_KEY: LIVE, VERCEL_ENV: 'production', NOD_LIVE_PAYMENTS_ENABLED: 'true' }), 'not_configured');
});

test('Mollie test credentials are never used on the production deployment', () => {
  assert.equal(mode({ PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: TEST, NODE_ENV: 'development' }), 'mollie_test');
  assert.equal(mode({ PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: TEST, VERCEL_ENV: 'preview', NODE_ENV: 'production' }), 'mollie_test');
  assert.equal(reason({ PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: TEST, VERCEL_ENV: 'production', NODE_ENV: 'production' }), 'test_key_in_production');
  assert.equal(reason({ PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: TEST, NODE_ENV: 'production' }), 'test_key_in_production');
});

test('live sales need a live key, the production deployment and the explicit activation flag', () => {
  const base = { PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: LIVE, VERCEL_ENV: 'production', NODE_ENV: 'production' };
  assert.equal(reason(base), 'live_not_activated');
  assert.equal(reason({ ...base, NOD_LIVE_PAYMENTS_ENABLED: 'yes' }), 'live_not_activated');
  assert.equal(mode({ ...base, NOD_LIVE_PAYMENTS_ENABLED: 'true' }), 'mollie_live');
  assert.equal(reason({ ...base, VERCEL_ENV: 'preview', NOD_LIVE_PAYMENTS_ENABLED: 'true' }), 'live_not_activated');
});

test('simulated payments can never run on a hosted deployment', () => {
  const { developmentPaymentsEnabled } = loadTsModule('lib/checkout-security.ts', { 'server-only': {} }, { process: { env: { NODE_ENV: 'production', PAYMENT_PROVIDER: 'development', ENABLE_DEVELOPMENT_PAYMENTS: 'true', VERCEL: '1', VERCEL_ENV: 'production', NOD_SITE_URL: 'http://localhost:3000/' } } }).module;
  assert.equal(developmentPaymentsEnabled(), false);
});

test('real email requires the explicit flag plus provider configuration', () => {
  const { emailDeliveryEnabled: on } = cfg();
  assert.equal(on({}), false);
  assert.equal(on({ NOD_EMAIL_DELIVERY: 'enabled' }), false);
  const smtp = { NOD_SMTP_HOST: 'mail.nerdsofdarts.nl', NOD_SMTP_USER: 'info@nerdsofdarts.nl', NOD_SMTP_PASSWORD: 'synthetic' };
  assert.equal(on(smtp), false, 'configured but not activated');
  assert.equal(on({ NOD_EMAIL_DELIVERY: 'enabled', RESEND_API_KEY: 'x', RESEND_FROM_EMAIL: 'a@b.c' }), false, 'Resend is no longer a transport');
  assert.equal(on({ NOD_EMAIL_DELIVERY: 'enabled', ...smtp }), true);
});
