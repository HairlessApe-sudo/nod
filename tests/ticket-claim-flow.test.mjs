import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const token = 'synthetic_journey_claim';
const session = { access_token: 'synthetic-session', user: { id: 'synthetic-user' } };
function journey(options) {
  assert.ok(fs.existsSync(new URL('../lib/ticket-claim-flow.ts', import.meta.url)), 'Claim journey lifecycle has not been implemented');
  return loadTsModule('lib/ticket-claim-flow.ts').module.createClaimJourney(options);
}

test('claim lifecycle requests authentication before attempting any claim', async () => {
  const states = [];
  let submits = 0;
  const flow = journey({ token, getSession: async () => ({ data: { session: null }, error: null }), submit: async () => { submits++; }, publish: s => states.push(s) });
  await flow.run();
  assert.equal(states.at(-1).status, 'auth_required');
  assert.equal(submits, 0);
});

test('claim lifecycle suppresses a disposed effect response', async () => {
  const states = [];
  let resolve;
  const waiting = new Promise(r => { resolve = r; });
  const flow = journey({ token, getSession: async () => ({ data: { session }, error: null }), submit: async () => waiting, publish: s => states.push(s) });
  await flow.run();
  const running = flow.confirm();
  await Promise.resolve();
  flow.dispose();
  const count = states.length;
  resolve({ status: 'success', receipt: 'claimed', ticket: {} });
  await running;
  assert.equal(states.length, count);
});

test('claim lifecycle cannot display a previous account response after sign-out', async () => {
  const states = [];
  let resolve;
  const waiting = new Promise(r => { resolve = r; });
  const flow = journey({ token, getSession: async () => ({ data: { session }, error: null }), submit: async () => waiting, publish: s => states.push(s) });
  await flow.run();
  const running = flow.confirm();
  await Promise.resolve();
  flow.onSession('SIGNED_OUT', null);
  resolve({ status: 'success', receipt: 'claimed', ticket: {} });
  await running;
  assert.equal(states.at(-1).status, 'auth_required');
});

test('claim lifecycle rejects malformed links before any Auth or claim request', async () => {
  const states = [];
  let requests = 0;
  const flow = journey({ token: 'invalid/token', getSession: async () => { requests++; }, submit: async () => { requests++; }, publish: s => states.push(s) });
  await flow.run();
  assert.equal(states.at(-1).failure.code, 'INVALID_REQUEST');
  assert.equal(requests, 0);
});

test('claim lifecycle sanitizes session-provider failures without attempting a claim', async () => {
  const states = [];
  let submits = 0;
  const flow = journey({ token, getSession: async () => { throw new Error('synthetic private Auth failure'); }, submit: async () => { submits++; }, publish: s => states.push(s) });
  await flow.run();
  assert.equal(states.at(-1).status, 'session_error');
  assert.equal(JSON.stringify(states).includes('private Auth'), false);
  assert.equal(submits, 0);
});

test('claim lifecycle maps an unauthorized claim back to authentication navigation', async () => {
  const states = [];
  const flow = journey({ token, getSession: async () => ({ data: { session }, error: null }), submit: async () => ({ status: 'error', failure: { success: false, code: 'AUTH_REQUIRED', error: 'synthetic' } }), publish: s => states.push(s) });
  await flow.run();
  assert.equal(states.at(-1).status, 'ready');
  await flow.confirm();
  assert.equal(states.at(-1).status, 'auth_required');
});
