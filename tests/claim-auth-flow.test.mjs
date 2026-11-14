import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const fixture = 'Ab_cd-EF0123456789';
const target = `/claim-ticket?token=${fixture}`;
const handle = '12345678-1234-4abc-8abc-123456789abc';
const credentials = { email: 'fixture@example.test', password: 'fixture-password' };
const signupCredentials = { ...credentials, name: 'Fixture Name' };
const session = { access_token: 'mock-session-value', user: { id: 'mock-user' } };
const signInMessage = 'Unable to sign in. Please try again.';
const signUpMessage = 'Unable to sign up. Please try again.';
function setup() {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) };
  const returns = loadTsModule('lib/claim-auth-return.ts').module;
  const loaded = loadTsModule('lib/claim-auth-flow.ts');
  returns.rememberClaimReturn(storage, target, Date.now(), () => handle);
  return { entries, storage, returns, flow: loaded.module, logs: loaded.logs };
}

// Assertions deliberately do not print provider arguments or target fixtures.
function resultIs(actual, expected) {
  assert.ok(JSON.stringify(actual) === JSON.stringify(expected), 'expected sanitized auth outcome');
}

test('password sign in returns the local claim target and consumes its handle', async () => {
  const { flow, storage, returns, logs } = setup();
  const calls = [];
  const auth = { async signInWithPassword(input) { calls.push(input); return { data: { session }, error: null }; } };
  resultIs(await flow.signInForClaim(auth, credentials, storage, handle), { kind: 'authenticated', target });
  assert.equal(returns.resolveClaimReturn(storage, handle), null);
  assert.ok(JSON.stringify(calls) === JSON.stringify([credentials]), 'provider receives credentials only');
  assert.equal(logs.length, 0);
});

test('immediate signup session returns claim and sends only allowed profile metadata', async () => {
  const { flow, storage, returns, logs } = setup();
  const calls = [];
  const auth = { async signUp(input) { calls.push(input); return { data: { session, user: session.user }, error: null }; } };
  resultIs(await flow.signUpForClaim(auth, signupCredentials, storage, handle), { kind: 'authenticated', target });
  assert.equal(returns.resolveClaimReturn(storage, handle), null);
  assert.ok(JSON.stringify(calls) === JSON.stringify([{ ...credentials, options: { data: { full_name: signupCredentials.name } } }]), 'no return data, opaque handle or redirect in provider payload');
  assert.equal(logs.length, 0);
});

test('confirmation signup retains the handle for a subsequent password login', async () => {
  const { flow, storage, returns } = setup();
  const auth = {
    async signUp() { return { data: { session: null, user: { id: 'mock-user' } }, error: null }; },
    async signInWithPassword() { return { data: { session }, error: null }; },
  };
  resultIs(await flow.signUpForClaim(auth, signupCredentials, storage, handle), { kind: 'confirmation_required' });
  assert.ok(returns.resolveClaimReturn(storage, handle) === target, 'confirmation keeps return');
  resultIs(await flow.signInForClaim(auth, credentials, storage, handle), { kind: 'authenticated', target });
  assert.equal(returns.resolveClaimReturn(storage, handle), null);
});

test('authenticated flows fall back to account for missing, expired, tampered or blocked returns', async () => {
  for (const method of ['signInForClaim', 'signUpForClaim']) {
    for (const scenario of ['missing', 'expired', 'future', 'malformed', 'redirect', 'invalid-handle', 'blocked-read', 'blocked-consume', 'no-storage']) {
      const { flow, storage, entries } = setup();
      let selectedStorage = storage;
      let selectedHandle = handle;
      const [key, raw] = [...entries][0];
      const record = JSON.parse(raw);
      if (scenario === 'missing') entries.clear();
      if (scenario === 'expired') entries.set(key, JSON.stringify({ ...record, createdAt: Date.now() - 30 * 60 * 1000 - 1 }));
      if (scenario === 'future') entries.set(key, JSON.stringify({ ...record, createdAt: Date.now() + 60 * 1000 }));
      if (scenario === 'malformed') entries.set(key, '{');
      if (scenario === 'redirect') entries.set(key, JSON.stringify({ ...record, target: 'https://evil.example/' }));
      if (scenario === 'invalid-handle') selectedHandle = target;
      if (scenario === 'blocked-read') selectedStorage = { ...storage, getItem() { throw new Error('blocked'); } };
      if (scenario === 'blocked-consume') selectedStorage = { ...storage, removeItem() { throw new Error('blocked'); } };
      if (scenario === 'no-storage') selectedStorage = null;
      const auth = {
        async signInWithPassword() { return { data: { session }, error: null }; },
        async signUp() { return { data: { session }, error: null }; },
      };
      resultIs(await flow[method](auth, signupCredentials, selectedStorage, selectedHandle), { kind: 'authenticated', target: '/account' });
    }
  }
});

test('provider arguments discard extra credential fields and never contain return state', async () => {
  for (const method of ['signInForClaim', 'signUpForClaim']) {
    const { flow, storage, logs } = setup();
    const calls = [];
    const receive = async input => { calls.push(input); return { data: { session }, error: null }; };
    const auth = { signInWithPassword: receive, signUp: receive };
    const extra = { ...signupCredentials, token: fixture, target, handle, options: { emailRedirectTo: target } };
    await flow[method](auth, extra, storage, handle);
    const serialized = JSON.stringify(calls);
    assert.ok(!serialized.includes(fixture) && !serialized.includes(handle) && !serialized.includes('/claim-ticket') && !serialized.includes('emailRedirectTo'), 'provider call contains no return state');
    assert.equal(logs.length, 0);
  }
});

test('exports only the two auth operations at runtime', () => {
  const { flow } = setup();
  assert.deepEqual(Object.keys(flow).sort(), ['signInForClaim', 'signUpForClaim']);
});

test('signup rejects malformed responses and provider failures without consuming', async () => {
  const failures = [
    {}, null, undefined, { data: null, error: null }, { data: {}, error: null },
    { data: { session: null, user: null }, error: null },
    { data: { session: null, user: {} }, error: null },
    { data: { session: null, user: { id: ' ' } }, error: null },
    { data: { user: { id: 'mock-user' } }, error: null },
    ...[{}, '', true, { access_token: '', user: { id: 'mock-user' } }, { access_token: 'mock-session-value', user: {} }].map(value => ({ data: { session: value, user: { id: 'mock-user' } }, error: null })),
    { data: { session }, error: { message: target } },
    { data: { session: null, user: { id: 'mock-user' } }, error: { message: target } },
    { data: { session } }, { data: { session }, error: undefined },
    () => { throw new Error(target); },
  ];
  for (const response of failures) {
    const { flow, storage, returns, logs } = setup();
    const auth = { async signUp() { return typeof response === 'function' ? response() : response; } };
    resultIs(await flow.signUpForClaim(auth, signupCredentials, storage, handle), { kind: 'error', message: signUpMessage });
    assert.ok(returns.resolveClaimReturn(storage, handle) === target, 'failed signup preserves return');
    assert.equal(logs.length, 0);
  }
});

test('sign in rejects provider errors, throws and malformed sessions without consuming', async () => {
  const failures = [
    null, undefined, {}, { data: null, error: null }, { data: {}, error: null },
    { data: { session: null, user: { id: 'mock-user' } }, error: null },
    ...[{}, true, 'invalid', { user: { id: 'mock-user' } }, { access_token: '', user: { id: 'mock-user' } }, { access_token: '  ', user: { id: 'mock-user' } }, { access_token: 'mock-session-value' }, { access_token: 'mock-session-value', user: {} }, { access_token: 'mock-session-value', user: { id: '' } }, { access_token: 'mock-session-value', user: { id: ' ' } }, { access_token: 'mock-session-value', user: { id: 1 } }].map(value => ({ data: { session: value }, error: null })),
    { data: { session }, error: { message: target } },
    { data: { session } }, { data: { session }, error: undefined },
    () => { throw new Error(target); },
  ];
  for (const response of failures) {
    const { flow, storage, returns, logs } = setup();
    const auth = { async signInWithPassword() { return typeof response === 'function' ? response() : response; } };
    resultIs(await flow.signInForClaim(auth, credentials, storage, handle), { kind: 'error', message: signInMessage });
    assert.ok(returns.resolveClaimReturn(storage, handle) === target, 'failed auth preserves return');
    assert.equal(logs.length, 0);
  }
});
