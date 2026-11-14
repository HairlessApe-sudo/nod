// A09 MODEL / MOCKED / NORMATIVE ONLY: not PostgreSQL or production RPC execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AtomicCheckoutModel, HOLD_MS, RETRY_MS } from './helpers/atomic-checkout-model.mjs';

const request = (quantity = 1, categoryId = 'a', eventId = 'event') => ({
  eventId,
  items: [{ categoryId, quantity }],
  holders: Array.from({ length: quantity }, (_, n) => ({
    categoryId, name: `Holder ${n}`, email: `holder${n}@example.invalid`, isPurchaser: n === 0,
  })),
});
const setup = (capacity = 1, categories = { a: 1, b: 1 }) => {
  let now = 0;
  const model = new AtomicCheckoutModel({ events: { event: { capacity, categories } }, clock: () => now });
  return { model, at: value => { now = value; } };
};
const draft = (model, key = 'key', payload = request(), scope = 'private-context') =>
  model.createDraft({ scope, key, request: payload });
const fails = code => error => error.code === code;

test('MODEL default draft holds inventory for exactly fifteen minutes', async () => {
  const { model } = setup();
  const result = await draft(model);
  assert.equal(result.reservationExpiresAt, HOLD_MS);
  assert.equal(result.reservationState, 'reserved');
  assert.equal(result.replayed, false);
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().items.length, 1);
  assert.equal(model.snapshot().holders.length, 1);
});

const barrier = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};

test('MODEL two queued buyers for the final ticket produce exactly one allocation', async () => {
  const { model } = setup();
  const gate = barrier();
  const lock = model.withEventLock('event', () => gate.promise);
  const buyers = [draft(model, 'first'), draft(model, 'second')];
  assert.equal(model.snapshot().orders.length, 0);
  gate.release();
  await lock;
  const results = await Promise.allSettled(buyers);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CAPACITY');
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL concurrent same-key requests return one original order with no extra writes', async () => {
  const { model } = setup();
  const results = await Promise.all([draft(model), draft(model)]);
  assert.equal(results[0].orderId, results[1].orderId);
  assert.deepEqual(results.map(result => result.replayed), [false, true]);
  const state = model.snapshot();
  for (const table of ['orders', 'items', 'holders', 'keys']) assert.equal(state[table].length, 1);
});

test('MODEL different keys allocate distinct orders inside total capacity', async () => {
  const { model } = setup(2, { a: 2 });
  const results = await Promise.all([draft(model, 'first'), draft(model, 'second')]);
  assert.notEqual(results[0].orderId, results[1].orderId);
  assert.equal(model.inventory('event').total, 2);
});

test('MODEL concurrent same-key changed payload conflicts rather than recovering another draft', async () => {
  const { model } = setup(3, { a: 3 });
  const results = await Promise.allSettled([draft(model), draft(model, 'key', request(2))]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].reason.code, 'PAYLOAD_CONFLICT');
  assert.equal(model.snapshot().orders.length, 1);
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL normalized digest is immutable across request mutation and private in public results', async () => {
  const { model } = setup(5, { a: 5 });
  const payload = request();
  payload.holders[0].name = ' Holder 0 ';
  payload.holders[0].email = ' HOLDER0@EXAMPLE.INVALID ';
  const pending = draft(model, 'key', payload);
  payload.holders[0].name = 'mutated after dispatch';
  const original = await pending;
  const before = model.snapshot();
  assert.equal((await draft(model)).orderId, original.orderId);
  await assert.rejects(draft(model, 'key', payload), fails('PAYLOAD_CONFLICT'));
  assert.deepEqual(model.snapshot(), before);
  assert.equal(before.holders[0].name, 'Holder 0');
  assert.match(before.keys[0].requestDigest, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(original).includes('Hash'), false);
  assert.equal(JSON.stringify(original).includes('Digest'), false);
});

test('MODEL category limits are TOTAL capacity, never a decrementing available counter', async () => {
  const { model } = setup(null, { a: 2 });
  await draft(model, 'one');
  await draft(model, 'two');
  await assert.rejects(draft(model, 'three'), fails('CAPACITY'));
  assert.equal(model.inventory('event').categories.a, 2);
});

test('MODEL shared event capacity spans categories even when each category has room', async () => {
  const { model } = setup(2, { a: 2, b: 2 });
  await draft(model, 'one', request(2));
  const before = model.snapshot();
  await assert.rejects(draft(model, 'two', request(1, 'b')), fails('CAPACITY'));
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL NULL category capacity is unbounded but still obeys the shared event limit', async () => {
  const { model } = setup(3, { a: null });
  await draft(model, 'one', request(3));
  await assert.rejects(draft(model, 'two'), fails('CAPACITY'));
  assert.equal(model.inventory('event').total, 3);
  const unbounded = setup(null, { a: null }).model;
  await draft(unbounded, 'one', request(20));
  await draft(unbounded, 'two', request(20));
  assert.equal(unbounded.inventory('event').total, 40);
});

test('MODEL twenty tickets is accepted; total above twenty across categories is invalid atomically', async () => {
  const { model } = setup(null, { a: null, b: null });
  await draft(model, 'twenty', request(20));
  const invalid = request(11);
  invalid.items.push({ categoryId: 'b', quantity: 10 });
  invalid.holders.push(...request(10, 'b').holders);
  const before = model.snapshot();
  await assert.rejects(draft(model, 'twenty-one', invalid), fails('INVALID'));
  assert.deepEqual(model.snapshot(), before);
});

for (const [label, change] of [
  ['zero', value => { value.items[0].quantity = 0; }],
  ['negative', value => { value.items[0].quantity = -1; }],
  ['fraction', value => { value.items[0].quantity = 1.5; }],
  ['string', value => { value.items[0].quantity = '1'; }],
  ['unsafe integer', value => { value.items[0].quantity = Number.MAX_SAFE_INTEGER + 1; }],
  ['duplicate category', value => { value.items.push({ ...value.items[0] }); }],
  ['missing holder', value => { value.holders = []; }],
  ['wrong holder category', value => { value.holders[0].categoryId = 'b'; }],
  ['unknown category', value => { value.items[0].categoryId = 'missing'; }],
]) {
  test(`MODEL invalid ${label} leaves every table unchanged`, async () => {
    const { model } = setup(20, { a: 20, b: 20 });
    const before = model.snapshot();
    const payload = request();
    change(payload);
    await assert.rejects(draft(model, 'invalid', payload), fails('INVALID'));
    assert.deepEqual(model.snapshot(), before);
  });
}

for (const point of ['afterOrder', 'afterItem', 'afterHolder', 'afterReserve', 'afterKey']) {
  test(`MODEL draft ${point} failure rolls back order/items/holders/reservation/key`, async () => {
    const { model } = setup(4, { a: 4 });
    await draft(model, 'existing');
    const before = model.snapshot();
    await assert.rejects(model.createDraft({ scope: 'private-context', key: 'failed', request: request(2), failAt: point }), fails(`INJECTED:${point}`));
    assert.deepEqual(model.snapshot(), before);
    assert.equal(model.inventory('event').total, 1);
    const retry = await draft(model, 'failed', request(2));
    assert.equal(retry.replayed, false);
    assert.equal(model.inventory('event').total, 3);
  });
}

test('MODEL expiration is strict at the exact boundary without a cleanup worker', async () => {
  const { model, at } = setup();
  await draft(model);
  at(HOLD_MS - 1);
  assert.equal(model.inventory('event').total, 1);
  await assert.rejects(draft(model, 'before-expiry'), fails('CAPACITY'));
  at(HOLD_MS);
  assert.equal(model.inventory('event').total, 0);
  assert.equal(model.snapshot().orders[0].inventoryState, 'reserved');
  assert.equal((await draft(model)).reservationState, 'expired');
  assert.equal(model.inventory('event').total, 0);
  await draft(model, 'at-expiry');
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL draft samples fresh event clock after a queued lock wait', async () => {
  const { model, at } = setup();
  await draft(model);
  const gate = barrier();
  const lock = model.withEventLock('event', () => gate.promise);
  const waiting = draft(model, 'waiting');
  at(HOLD_MS);
  gate.release();
  await lock;
  const result = await waiting;
  assert.equal(result.reservationExpiresAt, 2 * HOLD_MS);
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL replay reports current state without extending or re-reserving', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  const replacement = await draft(model, 'replacement');
  const before = model.snapshot();
  const replay = await draft(model);
  assert.equal(replay.orderId, original.orderId);
  assert.equal(replay.reservationExpiresAt, HOLD_MS);
  assert.equal(replay.reservationState, 'expired');
  assert.notEqual(replay.orderId, replacement.orderId);
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL different context or key cannot recover the original scoped order', async () => {
  const { model } = setup(4, { a: 4 });
  const original = await draft(model);
  const otherContext = await draft(model, 'key', request(), 'other-context');
  const otherKey = await draft(model, 'other-key');
  assert.equal(new Set([original.orderId, otherContext.orderId, otherKey.orderId]).size, 3);
  assert.equal(otherContext.replayed, false);
  assert.equal(otherKey.replayed, false);
});

test('MODEL retry expires at twenty-four hours and a durable tombstone forbids key recycling', async () => {
  const { model, at } = setup(3, { a: 3 });
  const original = await draft(model);
  at(RETRY_MS - 1);
  assert.equal((await draft(model)).orderId, original.orderId);
  at(RETRY_MS);
  const before = model.snapshot();
  await assert.rejects(draft(model), fails('RETRY_EXPIRED'));
  at(RETRY_MS * 100);
  await assert.rejects(draft(model), fails('RETRY_EXPIRED'));
  await assert.rejects(draft(model, 'key', request(2)), fails('PAYLOAD_CONFLICT'));
  assert.deepEqual(model.snapshot(), before);
  assert.equal(before.keys.length, 1);
});

test('MODEL active payment commits its own hold without double-counting capacity', async () => {
  const { model } = setup();
  const order = await draft(model);
  const result = await model.pay({ orderId: order.orderId, paymentId: 'paid-1' });
  assert.equal(result.outcome, 'fulfilled');
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().orders[0].inventoryState, 'committed');
  assert.equal(model.snapshot().tickets.length, 1);
  assert.equal(model.snapshot().outbox.length, 1);
});

test('MODEL lost HTTP response replay returns original id for a fresh HTTP-only receipt (scope simulation only)', async () => {
  const { model } = setup();
  const lost = await draft(model);
  const oldReceipt = model.receiptForHttp({ scope: 'private-context', orderId: lost.orderId, httpId: 'lost-http' });
  const recovered = await draft(model);
  const freshReceipt = model.receiptForHttp({ scope: 'private-context', orderId: recovered.orderId, httpId: 'retry-http' });
  assert.equal(recovered.orderId, lost.orderId);
  assert.equal(freshReceipt.orderId, lost.orderId);
  assert.equal(freshReceipt.httpOnly, true);
  assert.notEqual(freshReceipt.receiptId, oldReceipt.receiptId);
  assert.throws(() => model.receiptForHttp({ scope: 'other-context', orderId: lost.orderId, httpId: 'attacker-http' }), fails('DENIED'));
  assert.equal(model.snapshot().orders.length, 1);
});

// Lifecycle assertions below remain MODEL-only; no payment provider or real mail.
test('MODEL normalized category order replays one immutable multi-category draft', async () => {
  const { model } = setup(4, { a: 2, b: 2 });
  const payload = request(1, 'b');
  payload.items.push(...request().items);
  payload.holders.push(...request().holders);
  const original = await draft(model, 'ordered', payload);
  const before = model.snapshot();
  payload.items.reverse();
  const replay = await draft(model, 'ordered', payload);
  assert.equal(replay.orderId, original.orderId);
  assert.equal(replay.replayed, true);
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual(model.inventory('event').categories, { a: 1, b: 1 });
});

test('MODEL same scoped key across events conflicts while another context cannot recover it', async () => {
  const model = new AtomicCheckoutModel({ events: {
    event: { capacity: 2, categories: { a: 2 } },
    other: { capacity: 2, categories: { a: 2 } },
  }, clock: () => 0 });
  const results = await Promise.allSettled([
    draft(model), draft(model, 'key', request(1, 'a', 'other')),
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].reason.code, 'PAYLOAD_CONFLICT');
  const isolated = await draft(model, 'key', request(1, 'a', 'other'), 'other-context');
  assert.notEqual(isolated.orderId, results[0].value.orderId);
  assert.equal(isolated.replayed, false);
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.inventory('other').total, 1);
});

test('MODEL late payment winning the queue leaves no capacity for a new buyer', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  const results = await Promise.allSettled([
    model.pay({ orderId: original.orderId, paymentId: 'payment-first' }),
    draft(model, 'buyer-second'),
  ]);
  assert.equal(results[0].value.outcome, 'fulfilled');
  assert.equal(results[0].value.reacquired, true);
  assert.equal(results[1].reason.code, 'CAPACITY');
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().tickets.length, 1);
  assert.equal(model.snapshot().outbox.length, 1);
});

test('MODEL concurrent unavailable late callbacks persist exactly one paid review record', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  await draft(model, 'replacement');
  const results = await Promise.all([
    model.pay({ orderId: original.orderId, paymentId: 'same-review' }),
    model.pay({ orderId: original.orderId, paymentId: 'same-review' }),
  ]);
  assert.ok(results.every(result => result.outcome === 'payment_review' && result.recoverable));
  assert.equal(model.snapshot().payments.length, 1);
  assert.equal(model.snapshot().tickets.length, 0);
  assert.equal(model.snapshot().outbox.length, 0);
});

test('MODEL paid review draft replay reports current durable state without re-reserving', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  await draft(model, 'replacement');
  await model.pay({ orderId: original.orderId, paymentId: 'review-replay' });
  const before = model.snapshot();
  const replay = await draft(model);
  assert.equal(replay.orderId, original.orderId);
  assert.equal(replay.status, 'paid');
  assert.equal(replay.reservationState, 'payment_review');
  assert.equal(replay.reservationExpiresAt, original.reservationExpiresAt);
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL refunded draft replay reports committed current state, not a new reservation', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  await model.pay({ orderId: original.orderId, paymentId: 'refund-replay' });
  await model.refund(original.orderId);
  at(HOLD_MS + 1);
  const before = model.snapshot();
  const replay = await draft(model);
  assert.equal(replay.orderId, original.orderId);
  assert.equal(replay.status, 'refunded');
  assert.equal(replay.reservationState, 'committed');
  assert.equal(replay.reservationExpiresAt, original.reservationExpiresAt);
  assert.deepEqual(model.snapshot(), before);
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL cancellation and delayed failure cannot release a confirmed commitment', async () => {
  const { model } = setup();
  const original = await draft(model);
  await model.pay({ orderId: original.orderId, paymentId: 'confirmed-race' });
  const before = model.snapshot();
  await model.cancel(original.orderId);
  await model.markPaymentFailed({ orderId: original.orderId, paymentId: 'confirmed-race' });
  assert.deepEqual(model.snapshot(), before);
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL expired payment reacquires capacity at the exact hold boundary', async () => {
  const { model, at } = setup();
  const order = await draft(model);
  at(HOLD_MS);
  const result = await model.pay({ orderId: order.orderId, paymentId: 'late' });
  assert.equal(result.outcome, 'fulfilled');
  assert.equal(result.reacquired, true);
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().orders[0].inventoryState, 'committed');
});

test('MODEL late unavailable payment durably persists paid review without stock/tickets/outbox', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  const replacement = await draft(model, 'replacement');
  const review = await model.pay({ orderId: original.orderId, paymentId: 'late-unavailable' });
  assert.equal(review.outcome, 'payment_review');
  assert.equal(review.recoverable, true);
  const state = model.snapshot();
  assert.equal(state.orders[0].status, 'paid');
  assert.equal(state.orders[0].inventoryState, 'payment_review');
  assert.equal(state.payments[0].status, 'paid');
  assert.equal(state.tickets.length, 0);
  assert.equal(state.outbox.length, 0);
  assert.equal(model.inventory('event').total, 1);
  await model.cancel(replacement.orderId);
  const before = model.snapshot();
  const replay = await model.pay({ orderId: original.orderId, paymentId: 'late-unavailable' });
  assert.equal(replay.outcome, 'payment_review');
  assert.deepEqual(model.snapshot(), before);
  assert.equal(model.inventory('event').total, 0);
});

test('MODEL payment reacquisition obeys event-wide capacity across categories', async () => {
  const { model, at } = setup(1, { a: 5, b: 5 });
  const original = await draft(model);
  at(HOLD_MS);
  await draft(model, 'other-category', request(1, 'b'));
  const result = await model.pay({ orderId: original.orderId, paymentId: 'late-shared' });
  assert.equal(result.outcome, 'payment_review');
  assert.equal(model.inventory('event').total, 1);
  assert.deepEqual(model.inventory('event').categories, { a: 0, b: 1 });
});

test('MODEL expired payment and a new buyer race for one seat with only one successful allocation', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  const results = await Promise.allSettled([
    draft(model, 'new-buyer'),
    model.pay({ orderId: original.orderId, paymentId: 'race' }),
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].value.outcome, 'payment_review');
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().tickets.length, 0);
});

test('MODEL fresh post-wait payment clock cannot commit an expired hold over a newer allocation', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  const gate = barrier();
  const lock = model.withEventLock('event', () => gate.promise);
  const buyer = draft(model, 'new-buyer');
  const payment = model.pay({ orderId: original.orderId, paymentId: 'waited-payment' });
  at(HOLD_MS);
  gate.release();
  await lock;
  await buyer;
  assert.equal((await payment).outcome, 'payment_review');
  assert.equal(model.inventory('event').total, 1);
  assert.equal(model.snapshot().outbox.length, 0);
});

test('MODEL simultaneous duplicate fulfillment uses no additional stock, tickets, or mail', async () => {
  const { model } = setup(2, { a: 2 });
  const original = await draft(model, 'key', request(2));
  const results = await Promise.all([
    model.pay({ orderId: original.orderId, paymentId: 'duplicate' }),
    model.pay({ orderId: original.orderId, paymentId: 'duplicate' }),
  ]);
  assert.deepEqual(results.map(result => result.newlyCreated), [true, false]);
  const before = model.snapshot();
  assert.equal(before.payments.length, 1);
  assert.equal(before.tickets.length, 2);
  assert.equal(before.outbox.length, 1);
  assert.equal(model.inventory('event').total, 2);
  await model.pay({ orderId: original.orderId, paymentId: 'duplicate' });
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL a provider payment id cannot be moved to a second order', async () => {
  const { model } = setup(2, { a: 2 });
  const first = await draft(model, 'first');
  const second = await draft(model, 'second');
  await model.pay({ orderId: first.orderId, paymentId: 'bound' });
  const before = model.snapshot();
  await assert.rejects(model.pay({ orderId: second.orderId, paymentId: 'bound' }), fails('PAYMENT_CONFLICT'));
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL cancellation releases a pending hold immediately and replay stays cancelled', async () => {
  const { model } = setup();
  const original = await draft(model);
  await model.cancel(original.orderId);
  assert.equal(model.inventory('event').total, 0);
  const before = model.snapshot();
  await model.cancel(original.orderId);
  const replay = await draft(model);
  assert.equal(replay.orderId, original.orderId);
  assert.equal(replay.status, 'cancelled');
  assert.equal(replay.reservationState, 'released');
  assert.deepEqual(model.snapshot(), before);
  await draft(model, 'next');
});

for (const time of [0, HOLD_MS, RETRY_MS]) {
  test(`MODEL cancelled late payment at ${time} always reviews even with free capacity`, async () => {
    const { model, at } = setup();
    const original = await draft(model);
    await model.cancel(original.orderId);
    at(time);
    const result = await model.pay({ orderId: original.orderId, paymentId: 'cancelled-late' });
    assert.equal(result.outcome, 'payment_review');
    assert.equal(model.inventory('event').total, 0);
    assert.equal(model.snapshot().payments[0].status, 'paid');
    assert.equal(model.snapshot().tickets.length, 0);
    assert.equal(model.snapshot().outbox.length, 0);
  });
}

test('MODEL failed payment can retain a hold until expiry, without tickets or mail', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  await model.markPaymentFailed({ orderId: original.orderId, paymentId: 'failed' });
  assert.equal(model.snapshot().payments[0].status, 'failed');
  assert.equal(model.snapshot().orders[0].inventoryState, 'reserved');
  assert.equal(model.inventory('event').total, 1);
  await assert.rejects(draft(model, 'blocked'), fails('CAPACITY'));
  assert.equal(model.snapshot().tickets.length, 0);
  assert.equal(model.snapshot().outbox.length, 0);
  at(HOLD_MS);
  assert.equal(model.inventory('event').total, 0);
  await draft(model, 'available');
});

test('MODEL previously failed payment may succeed while its hold is still active', async () => {
  const { model } = setup();
  const original = await draft(model);
  await model.markPaymentFailed({ orderId: original.orderId, paymentId: 'retry-payment' });
  await model.pay({ orderId: original.orderId, paymentId: 'retry-payment' });
  assert.equal(model.snapshot().payments.length, 1);
  assert.equal(model.snapshot().payments[0].status, 'paid');
  assert.equal(model.inventory('event').total, 1);
});

test('MODEL committed/refunded inventory never restocks from refund, cancellation, failure, expiry, or duplicate success', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  await model.pay({ orderId: original.orderId, paymentId: 'paid-refunded' });
  await model.refund(original.orderId);
  at(HOLD_MS * 100);
  assert.equal(model.inventory('event').total, 1);
  const before = model.snapshot();
  await model.cancel(original.orderId);
  await model.refund(original.orderId);
  await model.markPaymentFailed({ orderId: original.orderId, paymentId: 'paid-refunded' });
  const duplicate = await model.pay({ orderId: original.orderId, paymentId: 'paid-refunded' });
  assert.equal(duplicate.newlyCreated, false);
  assert.deepEqual(model.snapshot(), before);
  assert.equal(before.orders[0].status, 'refunded');
  assert.equal(before.orders[0].inventoryState, 'committed');
  await assert.rejects(draft(model, 'no-restock'), fails('CAPACITY'));
});

test('MODEL confirmed replay reports current state and preserves the original expiry', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  await model.pay({ orderId: original.orderId, paymentId: 'confirmed' });
  at(HOLD_MS + 1);
  const before = model.snapshot();
  const replay = await draft(model);
  assert.equal(replay.status, 'confirmed');
  assert.equal(replay.reservationState, 'committed');
  assert.equal(replay.reservationExpiresAt, original.reservationExpiresAt);
  assert.deepEqual(model.snapshot(), before);
});

for (const point of ['afterPayment', 'afterCommit', 'afterTicket', 'afterOutbox']) {
  test(`MODEL fulfillment ${point} failure rolls back payment/commit/tickets/outbox together`, async () => {
    const { model } = setup(2, { a: 2 });
    const original = await draft(model, 'key', request(2));
    const before = model.snapshot();
    await assert.rejects(model.pay({ orderId: original.orderId, paymentId: 'atomic', failAt: point }), fails(`INJECTED:${point}`));
    assert.deepEqual(model.snapshot(), before);
    await model.pay({ orderId: original.orderId, paymentId: 'atomic' });
    assert.equal(model.snapshot().tickets.length, 2);
    assert.equal(model.snapshot().outbox.length, 1);
  });
}

test('MODEL review write failure rolls back but a successful retry durably records paid review', async () => {
  const { model, at } = setup();
  const original = await draft(model);
  at(HOLD_MS);
  await draft(model, 'replacement');
  const before = model.snapshot();
  await assert.rejects(model.pay({ orderId: original.orderId, paymentId: 'review-atomic', failAt: 'afterReview' }), fails('INJECTED:afterReview'));
  assert.deepEqual(model.snapshot(), before);
  assert.equal((await model.pay({ orderId: original.orderId, paymentId: 'review-atomic' })).outcome, 'payment_review');
  assert.equal(model.snapshot().payments.length, 1);
  assert.equal(model.snapshot().outbox.length, 0);
});
