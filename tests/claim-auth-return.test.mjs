import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const fixture = 'Ab_cd-EF0123456789';
const target = `/claim-ticket?token=${fixture}`;
const handle = '12345678-1234-4abc-8abc-123456789abc';
const otherHandle = '87654321-4321-4abc-9abc-cba987654321';
const now = 1_800_000_000_000;
function load(globals) { return loadTsModule('lib/claim-auth-return.ts', {}, globals).module; }
function memory() {
  const entries = new Map();
  return { entries, getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) };
}

test('accepts only exact local claim targets and canonicalizes encoding', () => {
  const { validateClaimReturnTarget: validate } = load();
  for (const value of [target, '/claim-ticket?token=abcdef012345', '/claim-ticket?token=' + 'a'.repeat(1024), '/claim-ticket?token=%41bc%5Fdef%2D123']) {
    assert.ok(validate(value)?.startsWith('/claim-ticket?token='), 'accepted local target');
  }
  assert.ok(validate('/claim-ticket?token=%41bc%5Fdef%2D123') === '/claim-ticket?token=Abc_def-123', 'canonical decoded alphabet');
  for (const value of [null, undefined, {}, 1, '', '/account', '//evil.example/claim-ticket?token=x', 'https://example.test/claim-ticket?token=x', '/claim-ticket/', '/claim-ticket/../claim-ticket?token=x', '/%63laim-ticket?token=x', '/claim-ticket?token=', '/claim-ticket?token=x&token=y', '/claim-ticket?token=x&next=/account', '/claim-ticket?token=x#', '/claim-ticket?token=x#fragment', '/claim-ticket?token=a+b', '/claim-ticket?token=a%20b', '/claim-ticket?token=%00', '/claim-ticket?token=x%0A', '/claim-ticket?token=x%0D', '/claim-ticket?token=x%E2%80%A8', '/claim-ticket?token=a\\b', '/claim-ticket?token=x\n', '/claim-ticket?token=' + 'a'.repeat(1025), '/claim-ticket?token=%ZZ', '/claim-ticket?token=x&']) {
    assert.ok(validate(value) === null, 'reject unsafe or ambiguous target');
  }
});

test('exports only the five return operations at runtime', () => {
  assert.deepEqual(Object.keys(load()).sort(), ['authReturnHref', 'getTabStorage', 'rememberClaimReturn', 'resolveClaimReturn', 'validateClaimReturnTarget']);
});

test('opaque handles preserve tab-local targets until explicitly consumed', () => {
  const api = load();
  const storage = memory();
  assert.equal(api.rememberClaimReturn(storage, target, now, () => handle), handle);
  assert.ok(api.resolveClaimReturn(storage, handle, now) === target, 'resolves target');
  assert.ok(api.resolveClaimReturn(storage, handle, now) === target, 'default does not consume');
  assert.equal(api.resolveClaimReturn(memory(), handle, now), null);
  assert.equal(api.rememberClaimReturn(storage, '/claim-ticket?token=another', now, () => otherHandle), otherHandle);
  assert.ok(api.resolveClaimReturn(storage, handle, now, true) === target, 'explicit consumption succeeds');
  assert.equal(api.resolveClaimReturn(storage, handle, now), null);
  assert.ok(api.resolveClaimReturn(storage, otherHandle, now) !== null, 'other flow survives');
});

test('auth links contain canonical opaque handles only', () => {
  const api = load();
  assert.equal(api.authReturnHref('/login', handle), `/login?return=${handle}`);
  assert.equal(api.authReturnHref('/signup', handle), `/signup?return=${handle}`);
  for (const invalid of [null, '', fixture, target, handle.toUpperCase(), '12345678-1234-1abc-8abc-123456789abc', '12345678-1234-4abc-7abc-123456789abc', `${handle}&next=x`, `${handle}\n`, `${handle}\r`, `${handle}\u2028`]) {
    assert.equal(api.authReturnHref('/login', invalid), '/login');
    assert.equal(api.authReturnHref('/signup', invalid), '/signup');
  }
});

test('storage expiry boundaries and invalid clocks fail closed', () => {
  const api = load();
  const storage = memory();
  api.rememberClaimReturn(storage, target, now, () => handle);
  assert.ok(api.resolveClaimReturn(storage, handle, now + 30 * 60 * 1000 - 1) === target, 'within TTL');
  for (const clock of [now - 1, now + 30 * 60 * 1000, Infinity, NaN]) {
    assert.equal(api.resolveClaimReturn(storage, handle, clock), null);
  }
  for (const clock of [NaN, Infinity, -Infinity]) {
    assert.equal(api.rememberClaimReturn(memory(), target, clock, () => handle), null);
  }
});

test('invalid records and unsafe stored redirects are rejected', () => {
  const api = load();
  const storage = memory();
  api.rememberClaimReturn(storage, target, now, () => handle);
  const [key, original] = [...storage.entries][0];
  const record = JSON.parse(original);
  for (const value of ['{', 'null', '[]', '1', '{}', JSON.stringify({ ...record, target: '/account' }), JSON.stringify({ ...record, target: '//evil.example/' }), JSON.stringify({ ...record, createdAt: 'invalid' }), JSON.stringify({ ...record, createdAt: null }), JSON.stringify({ ...record, createdAt: now + 1 })]) {
    storage.entries.set(key, value);
    assert.equal(api.resolveClaimReturn(storage, handle, now), null);
  }
  assert.equal(api.rememberClaimReturn(storage, '/account', now, () => handle), null);
  assert.equal(api.rememberClaimReturn(storage, target, now, () => 'invalid'), null);
  assert.equal(api.rememberClaimReturn(storage, target, now, () => handle.toUpperCase()), null);
  assert.equal(api.rememberClaimReturn(storage, target, now, () => { throw new Error('unavailable'); }), null);
});

test('storage and browser failures never escape or expose targets', () => {
  const api = load();
  assert.equal(api.getTabStorage(), null);
  assert.equal(api.rememberClaimReturn(null, target, now, () => handle), null);
  assert.equal(api.resolveClaimReturn(null, handle, now), null);
  const storage = memory();
  api.rememberClaimReturn(storage, target, now, () => handle);
  for (const operation of ['getItem', 'setItem', 'removeItem']) {
    const blocked = { ...storage, [operation]: () => { throw new Error('blocked'); } };
    if (operation === 'setItem') assert.equal(api.rememberClaimReturn(blocked, target, now, () => otherHandle), null);
    else assert.equal(api.resolveClaimReturn(blocked, handle, now, true), null);
  }
  const browser = {};
  Object.defineProperty(browser, 'sessionStorage', { get() { throw new Error('blocked'); } });
  assert.equal(load({ window: browser }).getTabStorage(), null);
  assert.equal(load({ window: { sessionStorage: storage } }).getTabStorage(), storage);
  assert.equal(load({ window: { sessionStorage: undefined } }).getTabStorage(), null);
  const defaultApi = load({ crypto: { randomUUID: () => handle } });
  assert.equal(defaultApi.rememberClaimReturn(memory(), target, now), handle);
  assert.equal(load().rememberClaimReturn(memory(), target, now), null);
});
