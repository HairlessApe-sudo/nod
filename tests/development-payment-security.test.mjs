import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const ORDER = '30000000-0000-4000-8000-000000000001';
const ENV = { NODE_ENV: 'development', PAYMENT_PROVIDER: 'development', ENABLE_DEVELOPMENT_PAYMENTS: 'true', NOD_SITE_URL: 'http://127.0.0.1:3000' };
function fixture(env = ENV, proof = true) {
  const calls = [];
  const { module, logs } = loadTsModule('app/api/payments/development/route.ts', {
    'server-only': {},
    'next/server': { NextResponse: { json: (data, init) => Response.json(data, init) } },
    '@/lib/supabase-admin': { supabaseAdmin: { from: name => { calls.push(name); throw new Error('Private database diagnostic'); } } },
    '@/lib/checkout-access': { checkoutCookieName: id => `fixture-${id}`, verifyCheckoutAccess: (id, value) => id === ORDER && value === 'valid-proof' },
    '@/lib/ticket-claims': { encryptClaimEmailPayload: () => { throw new Error('No encryption should execute'); }, generateTicketClaimData: () => { throw new Error('No claim should execute'); } },
  }, { process: { env }, TextDecoder });
  function request(body = { orderId: ORDER }, origin = 'http://127.0.0.1:3000', url = 'http://127.0.0.1:3000/api/payments/development') {
    const r = new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
    r.cookies = { get: name => proof && name === `fixture-${ORDER}` ? { value: 'valid-proof' } : undefined };
    return r;
  }
  return { POST: module.POST, calls, logs, request };
}

for (const override of [
  { ENABLE_DEVELOPMENT_PAYMENTS: undefined }, { ENABLE_DEVELOPMENT_PAYMENTS: 'TRUE' },
  { NODE_ENV: 'test' }, { NODE_ENV: undefined }, { PAYMENT_PROVIDER: 'mollie' },
  { VERCEL: '1' }, { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'preview' },
  { NOD_SITE_URL: 'https://nod.example.invalid' }, { NOD_SITE_URL: undefined },
  { NOD_SITE_URL: 'http://127.0.0.1:3000/private' },
]) test(`simulation fails closed for environment override ${JSON.stringify(override)}`, async () => {
  const f = fixture({ ...ENV, ...override });
  assert.equal((await f.POST(f.request())).status, 403);
  assert.deepEqual(f.calls, []);
});

for (const origin of [null, 'null', 'https://evil.example.invalid', 'http://localhost:3000'])
  test(`simulation denies absent or foreign Origin ${origin}`, async () => {
    const f = fixture();
    assert.equal((await f.POST(f.request(undefined, origin))).status, 403);
    assert.deepEqual(f.calls, []);
  });

test('local simulation requires a matching receipt proof before any order lookup', async () => {
  const f = fixture(ENV, false);
  const response = await f.POST(f.request());
  assert.equal(response.status, 404);
  assert.deepEqual(f.calls, []);
});

test('allowed development request sanitizes internal failures and never logs private diagnostics', async () => {
  const f = fixture();
  const response = await f.POST(f.request());
  assert.equal(response.status, 500);
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(await response.text(), /Private|database/);
  assert.doesNotMatch(JSON.stringify(f.logs), /Private|database/);
});

for (const orderId of [null, 42, '', 'not-a-uuid', `${ORDER}:bad`])
  test(`malformed simulation order ${JSON.stringify(orderId)} never queries`, async () => {
    const f = fixture();
    assert.equal((await f.POST(f.request({ orderId }))).status, 400);
    assert.deepEqual(f.calls, []);
  });

test('production denies simulation even with provider and opt-in misconfigured, before database I/O', async () => {
  const f = fixture({ ...ENV, NODE_ENV: 'production' });
  const response = await f.POST(f.request());
  assert.equal(response.status, 403);
  assert.deepEqual(f.calls, []);
  assert.equal(JSON.stringify(f.logs).includes('Private'), false);
});
