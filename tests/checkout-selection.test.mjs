import assert from 'node:assert/strict';
import test from 'node:test';
import * as jsx from 'react/jsx-runtime';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const plain = value => JSON.parse(JSON.stringify(value));
const selection = () => loadTsModule('lib/checkout-selection.ts').module;

function nodes(view) {
  if (view == null || typeof view !== 'object') return [];
  if (Array.isArray(view)) return view.flatMap(nodes);
  return [view, ...nodes(view.props?.children)];
}

function selectorHarness() {
  let quantities = {};
  const urls = [];
  const ticketTypes = [A, B].map((id, index) => ({ id, name: `Category ${index + 1}`, description: null, price_cents: 1250, quantity_available: null, catering_included: false }));
  const { module } = loadTsModule('components/TicketSelector.tsx', {
    'react/jsx-runtime': jsx,
    react: { useMemo: fn => fn(), useState: () => [quantities, update => { quantities = typeof update === 'function' ? update(quantities) : update; }] },
    'next/navigation': { useRouter: () => ({ push: url => urls.push(url) }) },
  });
  const render = () => module.default({ eventId: E, ticketTypes });
  const control = (name, action = 'Increase') => nodes(render()).find(node => node.props?.['aria-label'] === `${action} quantity for ${name}`);
  const count = name => nodes(render()).find(node => node.props?.['aria-label'] === `Selected quantity for ${name}`).props.children;
  return { render, control, count, urls };
}

// Deterministic functional state/element simulation, not a browser scheduler.
test('selector clamps per-type quantity even when a disabled or stale callback is invoked', () => {
  const selector = selectorHarness();
  for (let i = 0; i < 25; i++) selector.control('Category 1').props.onClick();
  assert.equal(selector.count('Category 1'), 20);
  assert.equal(selector.control('Category 1').props.disabled, true);
  assert.equal(selector.control('Category 2').props.disabled, true);
  assert.match(selector.control('Category 1').props.className, /h-11 w-11/);
});

test('selector shares the order cap across categories and sends the unchanged checkout contract', () => {
  const selector = selectorHarness();
  for (let i = 0; i < 8; i++) selector.control('Category 1').props.onClick();
  for (let i = 0; i < 15; i++) selector.control('Category 2').props.onClick();
  assert.equal(selector.count('Category 1'), 8);
  assert.equal(selector.count('Category 2'), 12);
  selector.control('Category 1', 'Decrease').props.onClick();
  assert.equal(selector.control('Category 2').props.disabled, false);
  selector.control('Category 2').props.onClick();
  const view = selector.render();
  const text = node => Array.isArray(node) ? node.map(text).join('') : node == null || typeof node === 'boolean' ? '' : typeof node === 'object' ? text(node.props?.children) : String(node);
  const copy = text(view);
  assert.match(copy, /20 tickets per order/);
  assert.match(copy, /does not reserve places/);
  assert.match(copy, /Availability is not guaranteed/);
  nodes(view).find(node => node.type === 'button' && node.props.children === 'Continue to player details').props.onClick();
  const url = new URL(selector.urls[0], 'https://synthetic.invalid');
  assert.equal(url.pathname, '/checkout');
  assert.equal(url.searchParams.get('event'), E);
  assert.equal(url.searchParams.get('items'), `${A}:7,${B}:13`);
});

function pageHarness(ticketIds = [A, B]) {
  const calls = [];
  function CheckoutForm() {}
  const { module } = loadTsModule('app/checkout/page.tsx', {
    'server-only': {},
    'react/jsx-runtime': jsx,
    'next/navigation': {
      redirect: path => { throw new Error(`redirect:${path}`); },
      notFound: () => { throw new Error('notFound'); },
    },
    '@/components/CheckoutForm': { __esModule: true, default: CheckoutForm },
    '@/lib/supabase': { supabase: { from(table) {
      calls.push(['from', table]);
      const result = { data: table === 'events' ? { id: E, name: 'Fixture event' } : ticketIds.map(id => ({ id, name: 'Fixture ticket', price_cents: 1250, catering_included: false })), error: null };
      const chain = {
        select: () => chain,
        eq: (...args) => { calls.push(['eq', ...args]); return chain; },
        in: async (...args) => { calls.push(['in', ...plain(args)]); return result; },
        maybeSingle: async () => result,
      };
      return chain;
    } } },
  }, { process: { env: {} } });
  return { calls, run: async params => {
    const view = await module.default({ searchParams: Promise.resolve(params) });
    return nodes(view).find(node => node.type === CheckoutForm).props;
  } };
}

for (const [label, params] of [
  ['invalid event', { event: 'bad', items: `${A}:1` }],
  ['missing event', { items: `${A}:1` }],
  ['array event', { event: [E], items: `${A}:1` }],
  ['array items', { event: E, items: [`${A}:1`] }],
  ['missing items', { event: E }],
  ['partially invalid selection', { event: E, items: `${A}:1,bad:1` }],
  ['quantity exceeds cap', { event: E, items: `${A}:1000000000` }],
  ['aggregate exceeds cap', { event: E, items: `${A}:20,${B}:1` }],
  ['duplicate IDs', { event: E, items: `${A}:1,${A.toUpperCase()}:1` }],
  ['extra delimiter', { event: E, items: `${A}:1:extra` }],
  ['exponent quantity', { event: E, items: `${A}:1e1` }],
  ['oversized query', { event: E, items: 'x'.repeat(2049) }],
]) test(`checkout page redirects ${label} before any database query`, async () => {
  const page = pageHarness();
  await assert.rejects(page.run(params), /^Error: redirect:\/$/);
  assert.deepEqual(page.calls, []);
});

test('checkout page preserves mixed-case selection and scopes published active event tickets', async () => {
  const page = pageHarness();
  const props = await page.run({ event: E.toUpperCase(), items: `${A.toUpperCase()}:8,${B}:12` });
  assert.equal(props.totalQuantity, 20);
  assert.equal(props.subtotalCents, 25000);
  assert.deepEqual(plain(props.items.map(({ ticketTypeId, quantity }) => ({ ticketTypeId, quantity }))), [
    { ticketTypeId: A.toUpperCase(), quantity: 8 }, { ticketTypeId: B, quantity: 12 },
  ]);
  for (const expected of [['eq', 'status', 'published'], ['eq', 'event_id', E.toUpperCase()], ['eq', 'active', true], ['in', 'id', [A.toUpperCase(), B]]]) {
    assert.ok(page.calls.some(call => JSON.stringify(call) === JSON.stringify(expected)), JSON.stringify(expected));
  }
});

test('checkout page rejects a missing or unrelated ticket before rendering a form', async () => {
  const page = pageHarness([B]);
  await assert.rejects(page.run({ event: E, items: `${A}:1` }), /notFound|Invalid ticket selection/);
});

test('JSON selection rejects invalid rows and enforces both quantity bounds', () => {
  const { parseCheckoutItems } = selection();
  const row = (quantity, ticketTypeId = A) => ({ ticketTypeId, quantity });
  const invalid = [null, undefined, {}, '', [], [null], [1], [{}], [{ quantity: 1 }], [row(1, 'bad')],
    ...[undefined, null, '1', true, NaN, Infinity, 0, -1, 1.5, 21, 1000000000].map(q => [row(q)]),
    [row(1), row(1)], [row(1), row(1, A.toUpperCase())], [row(20), row(1, B)],
    Array.from({ length: 21 }, (_, i) => row(1, `${i.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`))];
  for (const value of invalid) assert.equal(parseCheckoutItems(value), null, JSON.stringify(value));
  for (const quantity of [1, 20]) assert.deepEqual(plain(parseCheckoutItems([row(quantity)])), [row(quantity)]);
  const twenty = Array.from({ length: 20 }, (_, i) => row(1, `${i.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`));
  assert.deepEqual(plain(parseCheckoutItems(twenty)), twenty);
});

test('query selection is all-or-nothing with strict decimal syntax and bounded input', () => {
  const { parseCheckoutQuery } = selection();
  const valid = `${A.toUpperCase()}:8,${B}:12`;
  assert.deepEqual(plain(parseCheckoutQuery(valid)), [{ ticketTypeId: A.toUpperCase(), quantity: 8 }, { ticketTypeId: B, quantity: 12 }]);
  assert.deepEqual(plain(parseCheckoutQuery(`${A}:20`)), [{ ticketTypeId: A, quantity: 20 }]);
  const invalid = [null, undefined, [], [valid], {}, '', 'x'.repeat(2049), `${valid},bad:1`, `bad:1,${valid}`, `${valid},`, `,${valid}`,
    `${A}:1:${B}`, `${A}:1,${A.toUpperCase()}:1`, `${A}:20,${B}:1`,
    ...['', '0', '-1', '+1', '01', '1.0', '1e1', '1/2', 'Infinity', 'NaN', '21', ' 1', '1 ', '1\n'].map(q => `${A}:${q}`)];
  for (const value of invalid) assert.equal(parseCheckoutQuery(value), null, JSON.stringify(value));
});

test('shared selection validates UUIDs and preserves valid identifier spelling', () => {
  const { isUuid, parseCheckoutItems, MAX_TICKETS_PER_TYPE, MAX_TICKETS_PER_ORDER } = selection();
  assert.equal(MAX_TICKETS_PER_TYPE, 20);
  assert.equal(MAX_TICKETS_PER_ORDER, 20);
  for (const value of [A, A.toUpperCase()]) assert.equal(isUuid(value), true);
  for (const value of [null, undefined, [], {}, 1, '', 'bad', ` ${A}`, `${A}\n`, A.replaceAll('-', '')]) assert.equal(isUuid(value), false);
  const items = [{ ticketTypeId: A.toUpperCase(), quantity: 8 }, { ticketTypeId: B, quantity: 12 }];
  assert.deepEqual(plain(parseCheckoutItems(items)), items);
});
