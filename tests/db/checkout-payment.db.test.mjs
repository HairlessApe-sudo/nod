// REAL PostgreSQL 17 tests (local disposable database, reconstructed baseline + all migrations).
// Skipped unless NOD_ALLOW_LOCAL_DB_TESTS=1 and a loopback NOD_LOCAL_DB_URL are provided.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScratchDatabase, skipReason } from '../helpers/local-db.mjs';
import { seedEvent, draft, pay, counts, hex, serviceCall, uuid } from '../helpers/db-fixtures.mjs';

const skip = skipReason();
let db;
test.before(async () => { if (!skip) db = await createScratchDatabase(); });
test.after(async () => { await db?.drop(); });

test('all repository migrations apply on PostgreSQL 17 in order', { skip }, () => {
  assert.deepEqual(db.applied.map(f => f.slice(0, 14)), ['20261113141232', '20261114140000', '20261114180000', ...db.applied.slice(3).map(f => f.slice(0, 14))]);
});

test('concurrent buyers for the final ticket: exactly one reservation succeeds', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { capacity: 1, types: [{ name: 'Standard', price: 2500, qty: null }] });
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }])));
  const ok = results.filter(r => r.status === 'fulfilled');
  assert.equal(ok.length, 1);
  for (const r of results.filter(r => r.status === 'rejected')) assert.equal(r.reason.code, 'NOD91');
  const { rows: [{ n }] } = await db.pool.query(`SELECT count(*)::int n FROM public.orders WHERE inventory_event_id=$1`, [eventId]);
  assert.equal(n, 1);
});

test('ticket-type capacity is enforced independently of event capacity under concurrency', { skip }, async () => {
  const { eventId, ticketTypes: [vip, std] } = await seedEvent(db.pool, { capacity: 50, types: [{ name: 'VIP', price: 5000, qty: 2 }, { name: 'Standard', price: 2500, qty: null }] });
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => draft(db.pool, eventId, [{ ticketTypeId: vip, quantity: 1 }])));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 2);
  assert.ok(await draft(db.pool, eventId, [{ ticketTypeId: std, quantity: 3 }]));
});

test('server computes totals from stored prices; same idempotency key replays without a second hold', { skip }, async () => {
  const { eventId, ticketTypes: [a, b] } = await seedEvent(db.pool, { types: [{ name: 'A', price: 1250, qty: 10 }, { name: 'B', price: 999, qty: 10 }] });
  const key = hex();
  const first = await draft(db.pool, eventId, [{ ticketTypeId: a, quantity: 2 }, { ticketTypeId: b, quantity: 1 }], { key });
  assert.equal(first.totalCents, 2 * 1250 + 999);
  const replay = await draft(db.pool, eventId, [{ ticketTypeId: a, quantity: 2 }, { ticketTypeId: b, quantity: 1 }], { key });
  assert.equal(replay.orderId, first.orderId);
  assert.equal(replay.replayed, true);
  const { rows: [{ n }] } = await db.pool.query(`SELECT count(*)::int n FROM public.orders WHERE inventory_event_id=$1`, [eventId]);
  assert.equal(n, 1);
});

test('duplicate and concurrent payment callbacks issue tickets exactly once', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { types: [{ name: 'Standard', price: 2500, qty: 10 }] });
  const d = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 3 }]);
  const providerPaymentId = 'tr_synthetic_dupe';
  await pay(db.pool, d.orderId, { amount: d.totalCents, providerPaymentId });
  const again = await Promise.allSettled(Array.from({ length: 5 }, () => pay(db.pool, d.orderId, { amount: d.totalCents, providerPaymentId })));
  for (const r of again) if (r.status === 'rejected') assert.fail(`retry failed: ${r.reason.message}`);
  const c = await counts(db.pool, d.orderId);
  assert.equal(c.tickets, 3); assert.equal(c.payments, 1); assert.equal(c.status, 'paid'); assert.equal(c.inventory_state, 'committed');
});

test('first callbacks racing concurrently still produce one payment and one ticket per holder', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { types: [{ name: 'Standard', price: 2500, qty: 10 }] });
  const d = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 2 }]);
  const res = await Promise.allSettled(Array.from({ length: 4 }, () => pay(db.pool, d.orderId, { amount: d.totalCents, providerPaymentId: 'tr_synthetic_race' })));
  assert.ok(res.some(r => r.status === 'fulfilled'));
  const c = await counts(db.pool, d.orderId);
  assert.equal(c.tickets, 2); assert.equal(c.payments, 1);
});

test('payment amount mismatch is rejected without payment, ticket or inventory change', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { types: [{ name: 'Standard', price: 2500, qty: 10 }] });
  const d = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  await assert.rejects(pay(db.pool, d.orderId, { amount: d.totalCents - 1 }), e => e.code === 'NOD90');
  const c = await counts(db.pool, d.orderId);
  assert.deepEqual([c.tickets, c.payments, c.status, c.inventory_state], [0, 0, 'pending', 'reserved']);
});

test('unknown order and a payment id reused for another order are rejected', { skip }, async () => {
  await assert.rejects(pay(db.pool, uuid(), { amount: 100 }));
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { types: [{ name: 'Standard', price: 2500, qty: 10 }] });
  const a = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  const b = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  await pay(db.pool, a.orderId, { amount: a.totalCents, providerPaymentId: 'tr_synthetic_shared' });
  await assert.rejects(pay(db.pool, b.orderId, { amount: b.totalCents, providerPaymentId: 'tr_synthetic_shared' }), e => e.code === 'NOD90');
  assert.equal((await counts(db.pool, b.orderId)).tickets, 0);
});

test('late payment after reservation expiry fulfils only while capacity remains', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { capacity: 1, types: [{ name: 'Standard', price: 2500, qty: null }] });
  const early = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  await db.pool.query(`UPDATE public.orders SET expires_at = now() - interval '1 minute' WHERE id=$1`, [early.orderId]);
  // Capacity was released by expiry: a second buyer takes the only ticket and pays.
  const second = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  await pay(db.pool, second.orderId, { amount: second.totalCents });
  // The first buyer's late payment must not oversell: it enters reconciliation.
  const rows = await pay(db.pool, early.orderId, { amount: early.totalCents, providerPaymentId: 'tr_synthetic_late' });
  assert.equal(rows.length, 0);
  const c = await counts(db.pool, early.orderId);
  assert.equal(c.tickets, 0); assert.equal(c.status, 'paid'); assert.equal(c.inventory_state, 'payment_review');
  assert.equal(c.inventory_review.reason, 'capacity_unavailable');
  const { rows: [{ n }] } = await db.pool.query(`SELECT count(*)::int n FROM public.tickets WHERE event_id=$1`, [eventId]);
  assert.equal(n, 1);
  // Repeated late callbacks stay in review and never issue tickets.
  await pay(db.pool, early.orderId, { amount: early.totalCents, providerPaymentId: 'tr_synthetic_late' });
  assert.equal((await counts(db.pool, early.orderId)).tickets, 0);
  // A second, different payment for an order already paid is refused outright.
  await assert.rejects(pay(db.pool, early.orderId, { amount: early.totalCents, providerPaymentId: 'tr_synthetic_other' }), e => e.code === 'NOD90');
});

test('late payment after expiry with capacity still free is fulfilled', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { capacity: 5, types: [{ name: 'Standard', price: 2500, qty: null }] });
  const d = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 2 }]);
  await db.pool.query(`UPDATE public.orders SET expires_at = now() - interval '1 minute' WHERE id=$1`, [d.orderId]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  const c = await counts(db.pool, d.orderId);
  assert.equal(c.tickets, 2); assert.equal(c.inventory_state, 'committed');
});

test('cancelled checkout followed by a late payment goes to reconciliation, not fulfilment', { skip }, async () => {
  const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { types: [{ name: 'Standard', price: 2500, qty: 10 }] });
  const d = await draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]);
  await serviceCall(db.pool, 'SELECT public.cancel_checkout_draft($1)', [d.orderId]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  const c = await counts(db.pool, d.orderId);
  assert.equal(c.tickets, 0); assert.equal(c.inventory_state, 'payment_review'); assert.equal(c.inventory_review.reason, 'order_not_fulfillable');
});

test('cancelled, completed and draft events accept no new checkouts', { skip }, async () => {
  for (const status of ['cancelled', 'completed', 'draft']) {
    const { eventId, ticketTypes: [tt] } = await seedEvent(db.pool, { status });
    await assert.rejects(draft(db.pool, eventId, [{ ticketTypeId: tt, quantity: 1 }]), e => e.code === 'NOD91', status);
  }
});

test('browser roles cannot reserve, fulfil or cancel orders', { skip }, async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const sql of [`SELECT public.create_checkout_draft('x','x','x','{}'::jsonb,900)`,
      `SELECT * FROM public.fulfill_paid_order('${uuid()}','development','x','x',1,0,0,'{}'::jsonb,now(),'[]'::jsonb)`,
      `SELECT public.cancel_checkout_draft('${uuid()}')`]) {
      const c = await db.pool.connect();
      try { await c.query('BEGIN'); await c.query(`SET LOCAL ROLE ${role}`); await assert.rejects(c.query(sql), e => e.code === '42501', `${role}: ${sql}`); }
      finally { await c.query('ROLLBACK'); c.release(); }
    }
  }
});
