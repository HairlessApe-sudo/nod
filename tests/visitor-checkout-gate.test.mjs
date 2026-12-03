import assert from 'node:assert/strict';
import test from 'node:test';
import * as jsx from 'react/jsx-runtime';
import { loadTsModule } from './helpers/load-ts-module.mjs';

function nodes(view) {
  if (view == null || typeof view === 'boolean') return [];
  if (Array.isArray(view)) return view.flatMap(nodes);
  if (typeof view !== 'object') return [];
  return [view, ...nodes(view.props?.children)];
}

const contextId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const attemptKey = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const orderId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const draftResult = { success: true, orderId, orderNumber: 1001, subtotalCents: 1250, totalCents: 1250, status: 'pending', reservationState: 'active', reservationExpiresAt: '2030-01-01T00:00:00Z', replayed: false };
const response = result => ({ ok: true, json: async () => result });
class MapStorage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, value); }
  removeItem(key) { this.data.delete(key); }
}
const items = [{ ticketTypeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture ticket', priceCents: 1250, quantity: 1, cateringIncluded: false }];
const formProps = { eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', items, totalQuantity: 1, subtotalCents: 1250 };
const holders = [{ firstName: 'Synthetic', lastName: 'Player', email: 'player@example.invalid', phone: '', dietaryRequirements: 'No restrictions', isPurchaser: false }];

function text(view) {
  if (view == null || typeof view === 'boolean') return '';
  if (Array.isArray(view)) return view.map(text).join(' ');
  if (typeof view === 'object') return text(view.props?.children);
  return String(view);
}

// Deterministic hook/element harness, not a browser or React scheduler test.
// All requests are captured; the real APIs and their clients are never loaded.
function checkoutForm(props = {}, transport = async url => response(url === '/api/orders/context' ? { success: true, contextId } : url === '/api/orders/draft' ? draftResult : { success: true }), storage = new MapStorage()) {
  const values = [];
  const refs = [];
  const requests = [];
  let stateIndex = 0;
  let refIndex = 0;
  const window = { location: { href: '' }, sessionStorage: storage };
  function TicketHolderList() {}
  const { module } = loadTsModule('components/CheckoutForm.tsx', {
    react: {
      useState: initial => {
        const slot = stateIndex++;
        if (!(slot in values)) values[slot] = initial;
        return [values[slot], next => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }];
      },
      useRef: initial => refs[refIndex++] ??= { current: initial },
    },
    'react/jsx-runtime': jsx,
    '@/components/TicketHolderList': { __esModule: true, default: TicketHolderList },
  }, {
    window,
    crypto: { randomUUID: () => attemptKey },
    fetch: (url, init) => { requests.push({ url, init }); return transport(url, init); },
  });
  function render() {
    stateIndex = 0;
    refIndex = 0;
    return module.default({ ...formProps, ...props });
  }
  function fill() {
    const view = render();
    nodes(view).find(node => node.type === 'input' && node.props.id === 'purchaser-name').props.onChange({ target: { value: 'Synthetic Purchaser' } });
    nodes(view).find(node => node.type === 'input' && node.props.type === 'email').props.onChange({ target: { value: 'purchaser@example.invalid' } });
    nodes(view).find(node => node.type === 'input' && node.props.type === 'tel').props.onChange({ target: { value: 'synthetic-phone' } });
    nodes(view).find(node => node.type === TicketHolderList).props.onChange(holders);
  }
  return { render, fill, requests, window, storage };
}

for (const enabled of [false, true]) test(`checkout mode notice precedes personal-data entry (development=${enabled})`, () => {
  const view = checkoutForm({ developmentSimulationAllowed: enabled }).render();
  const copy = text(view);
  const notice = enabled ? 'Development simulation only.' : 'Checkout unavailable.';
  assert.ok(copy.indexOf(notice) >= 0 && copy.indexOf(notice) < copy.indexOf('Purchaser'), 'Explain availability before asking for purchaser/player details');
});

for (const props of [{}, { developmentSimulationAllowed: false }]) {
  test(`disabled simulation performs no fetch even on direct valid submit (${JSON.stringify(props)})`, async () => {
    const form = checkoutForm(props);
    form.fill();
    await form.render().props.onSubmit({ preventDefault() {} });
    assert.equal(form.requests.length, 0);
    assert.equal(form.window.location.href, '');
    const view = form.render();
    assert.equal(nodes(view).find(node => node.type === 'button').props.disabled, true);
    assert.match(text(view), /checkout unavailable/i);
    assert.match(text(view), /production payments.*(?:deferred|not available)/i);
    assert.doesNotMatch(text(view), /continue to payment/i);
  });
}

test('opt-in simulation is labeled development-only and preserves draft/payment payloads and claim return', async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => ({
    ok: true,
    json: async () => url === '/api/orders/context' ? { success: true, contextId } : url === '/api/orders/draft'
      ? draftResult
      : { success: true, orderId, tickets: [{ claimToken: 'synthetic-claim', claimExpiresAt: '2030-01-01T00:00:00Z' }] },
  }));
  form.fill();
  const view = form.render();
  const button = nodes(view).find(node => node.type === 'button');
  assert.equal(button.props.disabled, false);
  assert.equal(text(button), 'Simulate checkout (development only)');
  assert.match(text(view), /no real payment/i);
  assert.doesNotMatch(text(view), /continue to payment/i);
  await view.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.requests.map(request => request.url), ['/api/orders/context', '/api/orders/draft', '/api/payments/development']);
  assert.deepEqual(JSON.parse(form.requests[1].init.body), {
    eventId: formProps.eventId, customerName: 'Synthetic Purchaser', customerEmail: 'purchaser@example.invalid', customerPhone: 'synthetic-phone', items, holders,
  });
  assert.deepEqual(JSON.parse(form.requests[2].init.body), { orderId });
  assert.equal(form.requests[1].init.headers['Idempotency-Key'], attemptKey);
  assert.equal(form.requests[1].init.headers['X-Checkout-Context'], contextId);
  for (const [name, value] of Object.entries({ credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' })) assert.equal(form.requests[1].init[name], value);
  assert.equal(form.storage.data.size, 0);
  for (const { init } of form.requests) {
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/json');
  }
  const target = new URL(form.window.location.href, 'https://synthetic.invalid');
  assert.equal(target.pathname, '/checkout/success');
  assert.deepEqual(Object.fromEntries(target.searchParams), { order: orderId });
  assert.doesNotMatch(form.window.location.href, /synthetic-claim|claimExpiresAt/);
});

test('simulation blocks duplicate handler dispatch before rerender and allows retry after failure', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const form = checkoutForm({ developmentSimulationAllowed: true }, url => url === '/api/orders/context' ? response({ success: true, contextId }) : pending);
  form.fill();
  const submit = form.render().props.onSubmit;
  const first = submit({ preventDefault() {} });
  const duplicate = submit({ preventDefault() {} });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const requestsWhilePending = form.requests.length;
  const busyView = form.render();
  const busyButton = nodes(busyView).find(node => node.type === 'button');
  release({ ok: false, json: async () => ({ error: 'Synthetic draft rejected' }) });
  await Promise.all([first, duplicate]);
  assert.equal(requestsWhilePending, 2);
  assert.equal(busyButton.props.disabled, true);
  assert.match(text(busyButton), /development only/i);
  assert.match(text(form.render()), /Synthetic draft rejected/);
  assert.equal(nodes(form.render()).find(node => node.type === 'button').props.disabled, false);
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.length, 3);
  assert.equal(form.window.location.href, '');
});

test('lost payment response retains identity; explicit retry of paid committed replay skips second payment', async () => {
  let drafts = 0;
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => {
    if (url === '/api/orders/context') return response({ success: true, contextId });
    if (url === '/api/orders/draft') return response(++drafts === 1 ? draftResult : { ...draftResult, status: 'paid', reservationState: 'committed', replayed: true });
    throw new Error('Lost payment response');
  });
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.match(text(form.render()), /Something went wrong/);
  assert.equal(form.storage.data.size, 1);
  assert.equal(form.window.location.href, '');
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.filter(r => r.url === '/api/payments/development').length, 1);
  assert.equal(form.requests.filter(r => r.url === '/api/orders/context').length, 1);
  assert.equal(form.storage.data.size, 0);
  assert.equal(form.window.location.href, `/checkout/success?order=${orderId}`);
});

test('payment_review never pays again or offers to forget the attempt', async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => response(url === '/api/orders/context' ? { success: true, contextId } : { ...draftResult, status: 'paid', reservationState: 'payment_review', replayed: true }));
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.filter(r => r.url === '/api/payments/development').length, 0);
  assert.match(text(form.render()), /manual review/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
  assert.equal(form.storage.data.size, 1);
  assert.equal(form.window.location.href, '');
});

for (const reservationState of ['expired', 'released']) test(`${reservationState} pending keeps attempt and only explicit history-acknowledged reset allows new checkout`, async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => response(url === '/api/orders/context' ? { success: true, contextId } : { ...draftResult, reservationState, replayed: true }));
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.filter(r => r.url === '/api/payments/development').length, 0);
  assert.equal(form.storage.data.size, 1);
  const view = form.render();
  assert.match(text(view), /reservation.*expired/i);
  assert.match(text(view), /check your order history/i);
  const reset = nodes(view).find(n => n.type === 'button' && n.props.type === 'button');
  assert.match(text(reset), /start a new checkout/i);
  assert.equal(form.requests.length, 2);
  reset.props.onClick();
  assert.equal(form.requests.length, 2, 'reset must not create or replay anything');
  assert.equal(form.storage.data.size, 0);
  assert.doesNotMatch(text(form.render()), /reservation.*expired/i);
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.filter(r => r.url === '/api/orders/context').length, 2);
});

for (const patch of [
  { status: 'cancelled' }, { status: 'refunded' }, { status: 'expired' }, { status: 'failed' },
  { status: 'paid', reservationState: 'active' }, { reservationState: 'committed' },
  { success: false }, { orderId: 'not-a-uuid' }, { orderNumber: null }, { orderNumber: '1001' }, { totalCents: -1 },
  { subtotalCents: 1.5 }, { reservationExpiresAt: 'invalid' }, { replayed: undefined },
]) test(`non-payable or malformed draft fails closed and retains attempt: ${JSON.stringify(patch)}`, async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => response(url === '/api/orders/context' ? { success: true, contextId } : { ...draftResult, ...patch }));
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.filter(r => r.url === '/api/payments/development').length, 0);
  assert.equal(form.storage.data.size, 1);
  assert.equal(form.window.location.href, '');
  assert.match(text(form.render()), /check your order history/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
});

test('HTTP 200 without explicit payment success retains attempt and never navigates', async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => response(url === '/api/orders/context' ? { success: true, contextId } : url === '/api/orders/draft' ? draftResult : { success: false }));
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.storage.data.size, 1);
  assert.equal(form.window.location.href, '');
});

test('queued submit callbacks after definite completion cannot create a second order before navigation', async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true });
  form.fill();
  const queued = form.render().props.onSubmit;
  await queued({ preventDefault() {} });
  await queued({ preventDefault() {} });
  assert.equal(form.requests.length, 3);
  assert.equal(form.window.location.href, `/checkout/success?order=${orderId}`);
});

test('lost draft response persists before dispatch and fresh-module reload explicitly recovers same body and headers', async () => {
  const storage = new MapStorage();
  let persistedBeforeDraft = false;
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => {
    if (url === '/api/orders/context') return response({ success: true, contextId });
    persistedBeforeDraft = [...storage.data.values()].some(raw => JSON.parse(raw).key === attemptKey);
    throw new Error('Synthetic lost draft response');
  }, storage);
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(persistedBeforeDraft, true);
  assert.equal(form.requests.length, 2);
  assert.equal(form.window.location.href, '');
  assert.match(text(form.render()), /attempt is kept/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
  const saved = [...storage.data.values()][0];
  assert.deepEqual(JSON.parse(saved), { contextId, key: attemptKey });
  assert.doesNotMatch(saved, /purchaser|player|email|phone|holders|token|synthetic-phone|example\.invalid/i);
  const reload = checkoutForm({ developmentSimulationAllowed: true }, async url => {
    assert.notEqual(url, '/api/orders/context');
    return response(url === '/api/orders/draft' ? { ...draftResult, replayed: true } : { success: true });
  }, storage);
  assert.equal(reload.requests.length, 0, 'render/remount never retries automatically');
  reload.fill();
  await reload.render().props.onSubmit({ preventDefault() {} });
  assert.equal(reload.requests[0].url, '/api/orders/draft');
  assert.deepEqual(JSON.parse(JSON.stringify(reload.requests[0].init)), JSON.parse(JSON.stringify(form.requests[1].init)));
  assert.equal(storage.data.size, 0);
  assert.equal(reload.window.location.href, `/checkout/success?order=${orderId}`);
  assert.doesNotMatch(reload.window.location.href, /email|phone|token|claim|context|purchaser|player/i);
});

test('payload edits and HTTP 409 conflicts retain the exact scoped key without implicit new checkout', async () => {
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => url === '/api/orders/context'
    ? response({ success: true, contextId })
    : { ok: false, status: 409, json: async () => ({ error: 'Checkout payload conflict' }) });
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  const stored = [...form.storage.data.values()][0];
  nodes(form.render()).find(n => n.type === 'input' && n.props.type === 'email').props.onChange({ target: { value: 'edited@example.invalid' } });
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.equal(form.requests.length, 3);
  assert.deepEqual(form.requests[1].init.headers, form.requests[2].init.headers);
  assert.notEqual(form.requests[1].init.body, form.requests[2].init.body);
  assert.equal([...form.storage.data.values()][0], stored);
  assert.match(text(form.render()), /payload conflict/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
  assert.equal(form.window.location.href, '');
});

for (const operation of ['getItem', 'setItem']) test(`form storage ${operation} failure prevents any draft/payment POST`, async () => {
  const storage = new MapStorage();
  storage[operation] = () => { throw new Error('Synthetic storage failure'); };
  const form = checkoutForm({ developmentSimulationAllowed: true }, undefined, storage);
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.requests.map(r => r.url), operation === 'getItem' ? [] : ['/api/orders/context']);
  assert.match(text(form.render()), /check your order history/i);
  assert.equal(form.window.location.href, '');
});

test('old stored attempt with expired context authorization never acquires a replacement context', async () => {
  const storage = new MapStorage();
  storage.setItem(`nod:checkout-attempt:${formProps.eventId}`, JSON.stringify({ contextId, key: attemptKey }));
  const form = checkoutForm({ developmentSimulationAllowed: true }, async () => ({ ok: false, status: 403, json: async () => ({ error: 'Checkout context expired' }) }), storage);
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  await form.render().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.requests.map(r => r.url), ['/api/orders/draft', '/api/orders/draft']);
  assert.equal(storage.data.size, 1);
  assert.match(text(form.render()), /context expired.*check your order history/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
});

test('stale expired reset callback cannot clear a later manual-review or uncertain attempt', async () => {
  let current = { ...draftResult, reservationState: 'expired' };
  const form = checkoutForm({ developmentSimulationAllowed: true }, async url => response(url === '/api/orders/context' ? { success: true, contextId } : current));
  form.fill();
  await form.render().props.onSubmit({ preventDefault() {} });
  const staleReset = nodes(form.render()).find(n => n.type === 'button' && n.props.type === 'button').props.onClick;
  current = { ...draftResult, status: 'paid', reservationState: 'payment_review' };
  await form.render().props.onSubmit({ preventDefault() {} });
  staleReset();
  assert.equal(form.storage.data.size, 1);
  assert.match(text(form.render()), /manual review/i);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
  current = { success: false };
  await form.render().props.onSubmit({ preventDefault() {} });
  staleReset();
  assert.equal(form.storage.data.size, 1);
  assert.doesNotMatch(text(form.render()), /start a new checkout/i);
});

test('completed attempt clearing permits a later checkout in the same browser session', async () => {
  const first = checkoutForm({ developmentSimulationAllowed: true });
  first.fill();
  await first.render().props.onSubmit({ preventDefault() {} });
  assert.equal(first.storage.data.size, 0);
  const later = checkoutForm({ developmentSimulationAllowed: true }, undefined, first.storage);
  later.fill();
  await later.render().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(later.requests.map(r => r.url), ['/api/orders/context', '/api/orders/draft', '/api/payments/development']);
  assert.equal(later.storage.data.size, 0);
});

// The actual server page runs with an isolated process.env and synthetic query
// results. No environment files, Auth clients or real network are loaded.
const serverEventId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const serverItems = [{ ...items[0], ticketTypeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }];
async function checkoutPage(env) {
  function CheckoutForm() {}
  const query = table => {
    const result = { data: table === 'events'
      ? { id: serverEventId, name: 'Fixture event' }
      : [{ id: serverItems[0].ticketTypeId, name: items[0].name, price_cents: 1250, catering_included: false }], error: null };
    const chain = {
      select: () => chain, eq: () => chain,
      maybeSingle: async () => result, in: async () => result,
    };
    return chain;
  };
  const { module } = loadTsModule('app/checkout/page.tsx', {
    'server-only': {},
    'react/jsx-runtime': jsx,
    'next/navigation': {
      redirect: () => { throw new Error('Unexpected redirect'); },
      notFound: () => { throw new Error('Unexpected notFound'); },
    },
    '@/lib/supabase': { supabase: { from: query } },
    '@/components/CheckoutForm': { __esModule: true, default: CheckoutForm },
  }, { process: { env } });
  const view = await module.default({ searchParams: Promise.resolve({ event: serverEventId, items: `${serverItems[0].ticketTypeId}:1` }) });
  return nodes(view).find(node => node.type === CheckoutForm).props;
}

for (const badEnv of [
 { NODE_ENV:'development',PAYMENT_PROVIDER:'development' },
 { NODE_ENV:'development',PAYMENT_PROVIDER:'development',ENABLE_DEVELOPMENT_PAYMENTS:'true',NOD_SITE_URL:'https://nod.example.invalid' },
 { NODE_ENV:'development',PAYMENT_PROVIDER:'development',ENABLE_DEVELOPMENT_PAYMENTS:'true',NOD_SITE_URL:'http://127.0.0.1:3000',VERCEL:'1' },
]) test('server page never advertises simulation outside the explicit local opt-in', async()=>{
 assert.equal((await checkoutPage(badEnv)).developmentSimulationAllowed,false);
});

for (const nodeEnv of [undefined, 'development', 'test', 'production']) {
  for (const provider of [undefined, 'development', 'mollie', 'DEVELOPMENT']) {
    test(`server simulation gate: NODE_ENV=${nodeEnv}, PAYMENT_PROVIDER=${provider}`, async () => {
      const props = await checkoutPage({ NODE_ENV: nodeEnv, PAYMENT_PROVIDER: provider, ENABLE_DEVELOPMENT_PAYMENTS: 'true', NOD_SITE_URL: 'http://127.0.0.1:3000' });
      assert.equal(props.developmentSimulationAllowed, nodeEnv === 'development' && provider === 'development');
      assert.deepEqual(JSON.parse(JSON.stringify(props.items)), serverItems);
      assert.equal(props.totalQuantity, 1);
      assert.equal(props.subtotalCents, 1250);
    });
  }
}
