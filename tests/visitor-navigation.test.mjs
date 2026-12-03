import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTsModule } from './helpers/load-ts-module.mjs';

function Link({ prefetch, children, ...props }) {
  assert.equal(prefetch, false);
  return React.createElement('a', props, children);
}
const Image = 'img';
// NOD-20: one personal page (My NOD at /account); /account/tickets only redirects there.
const allowed = ['/', '/events', '/about', '/account', '/login', '/signup'];
const session = { access_token: 'synthetic-secret', user: { id: 'synthetic-id', email: 'private@example.invalid' } };
const nodes = view => view == null || typeof view !== 'object' ? [] : Array.isArray(view) ? view.flatMap(nodes) : [view, ...nodes(view.props?.children)];
const text = view => view == null || typeof view === 'boolean' ? '' : Array.isArray(view) ? view.map(text).join(' ') : typeof view === 'object' ? text(view.props?.children) : String(view);
const links = view => nodes(view).filter(node => node.type === Link);
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const baseMocks = { 'react/jsx-runtime': jsx, 'next/link': { __esModule: true, default: Link }, 'next/image': { __esModule: true, default: Image } };

// Actual component modules with persistent deterministic hooks, not a browser or
// React scheduler. Unexpected imports/network/SDK mutations fail closed.
function header({ pathname = '/events/synthetic', logo, ssr = false } = {}) {
  const values = [], refs = [], effects = [], calls = [], updates = [];
  let stateIndex = 0, refIndex = 0, listener, cleanup, resolve, reject, inCallback = false;
  const pending = new Promise((a, b) => { resolve = a; reject = b; });
  const auth = {
    getSession() { assert.equal(inCallback, false); calls.push('getSession'); return pending; },
    onAuthStateChange(fn) { calls.push('subscribe'); listener = fn; return { data: { subscription: { unsubscribe() { calls.push('unsubscribe'); } } } }; },
  };
  const hooks = ssr ? React : {
    useState(initial) { const slot = stateIndex++; if (!(slot in values)) values[slot] = initial; return [values[slot], next => { updates.push(next); values[slot] = typeof next === 'function' ? next(values[slot]) : next; }]; },
    useRef(initial) { return refs[refIndex++] ??= { current: initial }; },
    useId: () => 'synthetic-menu',
    useEffect(fn) { effects.push(fn); },
  };
  const mocks = { ...baseMocks, react: hooks, 'next/navigation': { usePathname: () => pathname }, '@/lib/supabase': { supabase: new Proxy({ auth: new Proxy(auth, { get(target, key) { assert.ok(key in target, `Forbidden Auth operation ${String(key)}`); return target[key]; } }) }, { get(target, key) { assert.equal(key, 'auth', 'No data/claim access'); return target[key]; } }) } };
  if (logo !== undefined) mocks['@/lib/visitor-content'] = { SITE: { name: 'Synthetic community' }, VISITOR_NAVIGATION: [{ href: '/', label: 'Home' }, { href: '/events', label: 'Events' }, { href: '/about', label: 'About NOD' }], VISITOR_ASSETS: { logo } };
  const { module, logs } = loadTsModule('components/SiteHeader.tsx', mocks);
  return {
    render() { stateIndex = 0; refIndex = 0; effects.length = 0; return module.default(); },
    ssr: () => renderToStaticMarkup(React.createElement(module.default)),
    mount() { cleanup = effects[0](); },
    close() { cleanup(); },
    event(event, value) { inCallback = true; try { return listener(event, value); } finally { inCallback = false; } },
    resolve, reject, calls, updates, logs,
  };
}

function assertSafeLinks(view) {
  for (const link of links(view)) {
    assert.ok(allowed.includes(link.props.href), link.props.href);
    assert.equal(link.props.prefetch, false);
    assert.match(link.props.className, /min-h-11/);
  }
}

test('SSR header has neutral branding and implemented navigation without Auth I/O', () => {
  const h = header({ ssr: true });
  const html = h.ssr();
  assert.match(html, /NOD/);
  assert.match(html, /LOGO PLACEHOLDER/);
  for (const href of allowed) assert.ok(html.includes(`href="${href}"`));
  assert.match(html, /aria-current="page"/);
  assert.doesNotMatch(html, /synthetic-secret|private@example|claim|returnTo/);
  assert.deepEqual(h.calls, []);
  const view = header().render();
  assertSafeLinks(view);
  assert.equal(links(view).find(link => link.props.href === '/events').props['aria-current'], 'page');
  assert.equal(links(view).find(link => link.props.href === '/').props['aria-current'], undefined);
});

test('footer reuses shared site/navigation, with no invented destinations or Auth I/O', () => {
  const { module: content } = loadTsModule('lib/visitor-content.ts');
  const { module } = loadTsModule('components/SiteFooter.tsx', baseMocks);
  const view = module.default();
  assert.match(text(view), new RegExp(content.SITE.name));
  for (const item of content.VISITOR_NAVIGATION) assert.ok(links(view).some(link => link.props.href === item.href && text(link) === item.label));
  assertSafeLinks(view);
  assert.equal(view.type, 'footer');
});

test('session display follows SDK lookup/events without PII, authorization or mutations', async () => {
  const h = header();
  assert.ok(links(h.render()).some(link => link.props.href === '/login'));
  h.mount();
  assert.deepEqual([...h.calls].sort(), ['getSession', 'subscribe']);
  h.resolve({ data: { session }, error: null });
  await flush();
  assert.ok(!links(h.render()).some(link => link.props.href === '/login' || link.props.href === '/signup'));
  assert.ok(links(h.render()).some(link => link.props.href === '/account'));
  assert.doesNotMatch(text(h.render()), /synthetic-secret|private@example|synthetic-id/);
  h.event('SIGNED_OUT', null);
  assert.ok(links(h.render()).some(link => link.props.href === '/login'));
  h.event('SIGNED_IN', session);
  assert.ok(!links(h.render()).some(link => link.props.href === '/signup'));
  h.close();
  assert.deepEqual([...h.calls].sort(), ['getSession', 'subscribe', 'unsubscribe']);
  assert.deepEqual(h.logs, []);
});

for (const outcome of ['error', 'rejection']) test(`lookup ${outcome} keeps anonymous links and no sensitive error output`, async () => {
  const h = header(); h.render(); h.mount();
  if (outcome === 'error') h.resolve({ data: { session }, error: { message: 'private@example.invalid' } });
  else h.reject(new Error('private@example.invalid'));
  await flush();
  assert.ok(links(h.render()).some(link => link.props.href === '/signup'));
  assert.doesNotMatch(text(h.render()), /private@example/);
  assert.deepEqual(h.logs, []);
  h.close();
});

for (const late of ['session', 'empty', 'rejection']) test(`later Auth events win over stale initial ${late}`, async () => {
  const h = header(); h.render(); h.mount();
  const signedIn = late !== 'session';
  h.event(signedIn ? 'SIGNED_IN' : 'SIGNED_OUT', signedIn ? session : null);
  if (late === 'rejection') h.reject(new Error('synthetic'));
  else h.resolve({ data: { session: late === 'session' ? session : null }, error: null });
  await flush();
  assert.equal(links(h.render()).some(link => link.props.href === '/login'), !signedIn);
  h.close();
});

test('disposed effect ignores queued lookup and SDK callbacks, and replay gets a fresh guard', async () => {
  const h = header(); h.render(); h.mount(); h.close();
  const before = h.updates.length;
  h.event('SIGNED_IN', session);
  h.resolve({ data: { session }, error: null });
  await flush();
  assert.equal(h.updates.length, before);
  assert.equal(h.calls.filter(call => call === 'unsubscribe').length, 1);
  h.render(); h.mount(); await flush();
  assert.ok(!links(h.render()).some(link => link.props.href === '/login'));
  h.close();
  assert.equal(h.calls.filter(call => call === 'unsubscribe').length, 2);
});

const toggle = view => nodes(view).find(node => node.type === 'button' && node.props['aria-controls']);
const controlledMenu = view => nodes(view).find(node => node.props?.id === toggle(view)?.props['aria-controls']);

test('mobile disclosure is closed/nonfocusable by default, responsive, labeled and toggles', () => {
  const h = header();
  let view = h.render();
  assert.ok(toggle(view), 'Mobile disclosure toggle exists');
  assert.equal(toggle(view).props.type, 'button');
  assert.equal(toggle(view).props['aria-expanded'], false);
  assert.match(text(toggle(view)), /menu/i);
  assert.match(toggle(view).props.className, /min-h-11/);
  assert.match(toggle(view).props.className, /min-w-11/);
  assert.match(toggle(view).props.className, /md:hidden/);
  assert.match(controlledMenu(view).props.className, /(?:^|\s)hidden(?:\s|$)/);
  assert.match(controlledMenu(view).props.className, /md:flex/);
  toggle(view).props.onClick(); view = h.render();
  assert.equal(toggle(view).props['aria-expanded'], true);
  assert.doesNotMatch(controlledMenu(view).props.className, /(?:^|\s)hidden(?:\s|$)/);
  assertSafeLinks(view);
  toggle(view).props.onClick(); view = h.render();
  assert.equal(toggle(view).props['aria-expanded'], false);
});

test('Escape closes mobile disclosure and restores toggle focus; every navigation link closes it', () => {
  const h = header();
  let view = h.render();
  assert.ok(toggle(view), 'Mobile disclosure toggle exists');
  let focused = 0, prevented = 0;
  toggle(view).props.ref.current = { focus() { focused++; } };
  toggle(view).props.onClick(); view = h.render();
  view.props.onKeyDown({ key: 'Tab', preventDefault() { prevented++; } });
  assert.equal(toggle(h.render()).props['aria-expanded'], true);
  view.props.onKeyDown({ key: 'Escape', preventDefault() { prevented++; } });
  assert.equal(toggle(h.render()).props['aria-expanded'], false);
  assert.equal(focused, 1); assert.equal(prevented, 1);
  for (const href of allowed) {
    toggle(h.render()).props.onClick(); view = h.render();
    links(view).find(link => link.props.href === href).props.onClick();
    assert.equal(toggle(h.render()).props['aria-expanded'], false, href);
  }
});

for (const pathname of ['/claim-ticket', '/login', '/signup']) test(`contextual Auth controls stay with the existing opaque-return flow on ${pathname}`, () => {
  const view = header({ pathname }).render();
  assert.equal(links(view).some(link => link.props.href === '/login' || link.props.href === '/signup'), false, 'generic header Auth links must not discard a claim return handle');
  assert.ok(links(view).some(link => link.props.href === '/account'));
});

for (const source of ['lookup', 'SDK event']) test(`stale INITIAL_SESSION cannot roll back a later ${source} session snapshot`, async () => {
  const h = header(); h.render(); h.mount();
  if (source === 'lookup') { h.resolve({ data: { session }, error: null }); await flush(); }
  else { h.event('SIGNED_IN', session); h.event('SIGNED_OUT', null); }
  h.event('INITIAL_SESSION', source === 'lookup' ? null : session);
  assert.equal(links(h.render()).some(link => link.props.href === '/login'), source !== 'lookup');
  h.close();
});

test('header accepts configured shared logo instead of placeholder', () => {
  const view = header({ logo: { src: '/branding/synthetic.svg', width: 120, height: 40, alt: 'Synthetic logo' } }).render();
  const image = nodes(view).find(node => node.type === Image);
  assert.equal(image.props.src, '/branding/synthetic.svg');
  assert.equal(image.props.alt, 'Synthetic logo');
  assert.equal(image.props.width, 120);
  assert.doesNotMatch(text(view), /LOGO PLACEHOLDER/);
});
