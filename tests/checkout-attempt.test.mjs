import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const eventId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const contextId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
class MapStorage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, value); }
  removeItem(key) { this.data.delete(key); }
}
function helper(storage = new MapStorage(), transport = async () => ({ ok: true, json: async () => ({ success: true, contextId }) })) {
  const calls = [];
  let generated = 0;
  const { module } = loadTsModule('lib/checkout-attempt.ts', {}, {
    window: { sessionStorage: storage },
    crypto: { randomUUID() { generated++; return key; } },
    fetch: (...args) => { calls.push(args); return transport(...args); },
  });
  return { module, storage, calls, generated: () => generated };
}

test('context completes before UUID generation and private-free persistence; reload reuses identity without preflight', async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const h = helper(undefined, () => wait);
  const pending = h.module.getCheckoutAttempt(eventId);
  assert.equal(h.calls.length, 1);
  assert.equal(h.generated(), 0);
  assert.equal(h.storage.data.size, 0);
  release({ ok: true, json: async () => ({ success: true, contextId }) });
  const attempt = await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(attempt)), { contextId, key });
  assert.equal(h.generated(), 1);
  assert.equal(h.storage.data.size, 1);
  assert.deepEqual(JSON.parse([...h.storage.data.values()][0]), { contextId, key });
  assert.deepEqual(JSON.parse(h.calls[0][1].body), {});
  assert.equal(h.calls[0][0], '/api/orders/context');
  for (const [name, value] of Object.entries({ method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' })) assert.equal(h.calls[0][1][name], value);
  const reload = helper(h.storage);
  assert.deepEqual(JSON.parse(JSON.stringify(await reload.module.getCheckoutAttempt(eventId))), { contextId, key });
  assert.equal(reload.calls.length, 0);
  assert.equal(reload.generated(), 0);
});

test('per-event storage isolation and matching-only completion clearing', async () => {
  const h = helper();
  const first = await h.module.getCheckoutAttempt(eventId);
  const secondEvent = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  await h.module.getCheckoutAttempt(secondEvent);
  assert.equal(h.storage.data.size, 2);
  h.module.clearCheckoutAttempt(eventId, { contextId, key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
  assert.equal(h.storage.data.size, 2);
  h.module.clearCheckoutAttempt(eventId.toUpperCase(), first);
  assert.equal(h.storage.data.size, 1);
  assert.equal(h.storage.getItem(`nod:checkout-attempt:${secondEvent}`) !== null, true);
});

for (const raw of ['{broken', '{}', JSON.stringify({ contextId, key: 'invalid' }), JSON.stringify({ contextId, key, email: 'private@example.invalid' })]) test(`malformed stored attempt fails closed without preflight: ${raw}`, async () => {
  const storage = new MapStorage();
  storage.setItem(`nod:checkout-attempt:${eventId}`, raw);
  const h = helper(storage);
  await assert.rejects(h.module.getCheckoutAttempt(eventId), /check your order history/i);
  assert.equal(h.calls.length, 0);
  assert.equal(h.generated(), 0);
  assert.equal(storage.getItem(`nod:checkout-attempt:${eventId}`), raw);
});

for (const operation of ['getItem', 'setItem']) test(`storage ${operation} failure prevents usable attempt`, async () => {
  const storage = new MapStorage();
  storage[operation] = () => { throw new Error('Synthetic storage unavailable'); };
  const h = helper(storage);
  await assert.rejects(h.module.getCheckoutAttempt(eventId), /safely recover/i);
  assert.equal(h.calls.length, operation === 'getItem' ? 0 : 1);
});

test('silently discarded writes cannot authorize a draft', async () => {
  const storage = new MapStorage();
  storage.setItem = () => {};
  const h = helper(storage);
  await assert.rejects(h.module.getCheckoutAttempt(eventId), /safely recover/i);
  assert.equal(h.calls.length, 1);
});

for (const result of [{ success: false, contextId }, { success: true, contextId: 'invalid' }, { contextId }]) test(`invalid preflight cannot generate or persist a key: ${JSON.stringify(result)}`, async () => {
  const h = helper(undefined, async () => ({ ok: true, json: async () => result }));
  await assert.rejects(h.module.getCheckoutAttempt(eventId), /safely recover/i);
  assert.equal(h.generated(), 0);
  assert.equal(h.storage.data.size, 0);
});

test('no weak fallback when crypto.randomUUID is absent', async () => {
  const storage = new MapStorage();
  const { module } = loadTsModule('lib/checkout-attempt.ts', {}, {
    window: { sessionStorage: storage }, crypto: {},
    fetch: async () => ({ ok: true, json: async () => ({ success: true, contextId }) }),
  });
  await assert.rejects(module.getCheckoutAttempt(eventId), /safely recover/i);
  assert.equal(storage.data.size, 0);
});

test('independent initial tabs retain independent context identities', async () => {
  const otherContext = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const first = helper();
  const second = helper(undefined, async () => ({ ok: true, json: async () => ({ success: true, contextId: otherContext }) }));
  assert.equal((await first.module.getCheckoutAttempt(eventId)).contextId, contextId);
  assert.equal((await second.module.getCheckoutAttempt(eventId)).contextId, otherContext);
  assert.notEqual([...first.storage.data.values()][0], [...second.storage.data.values()][0]);
});
