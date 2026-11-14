import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const TOKEN = 'synthetic_client_claim';
const SESSION = { access_token: 'synthetic-session-a', user: { id: 'synthetic-actor-a' } };
const SUCCESS = { success: true, ticket: { ticket_number: 12,
  event: { name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
  player: { first_name: 'Fixture', last_name: 'Participant' },
} };
function create(options = {}) {
  assert.ok(fs.existsSync(new URL('../lib/ticket-claim-client.ts', import.meta.url)), 'Claim client controller has not been implemented');
  return loadTsModule('lib/ticket-claim-client.ts').module.createClaimClient(options);
}

test('claim client coalesces simultaneous explicit submissions into one HTTP request', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; return Response.json(SUCCESS); } });
  const results = await Promise.all([client.submit(TOKEN, SESSION), client.submit(TOKEN, SESSION)]);
  assert.equal(calls, 1);
  assert.ok(results.every(r => r.status === 'success' && r.receipt === 'claimed'));
});

test('claim client confirms a same-session repeat only from an actual successful receipt', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; return Response.json(SUCCESS); } });
  await client.submit(TOKEN, SESSION);
  const repeated = await client.submit(TOKEN, SESSION);
  assert.equal(repeated.status, 'success');
  assert.equal(repeated.receipt, 'already_claimed_self');
  assert.equal(calls, 1);
});

test('claim client does not reuse a receipt across accounts or access tokens', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; return Response.json(SUCCESS); } });
  await client.submit(TOKEN, SESSION);
  await client.submit(TOKEN, { access_token: 'synthetic-session-b', user: { id: 'synthetic-actor-b' } });
  assert.equal(calls, 2);
});

test('claim client expires cached receipts and never treats a stale receipt as server proof', async () => {
  let now = 0;
  let calls = 0;
  const client = create({ now: () => now, receiptTtlMs: 10, fetch: async () => { calls++; return Response.json(SUCCESS); } });
  await client.submit(TOKEN, SESSION);
  now = 11;
  await client.submit(TOKEN, SESSION);
  assert.equal(calls, 2);
});

test('claim client times out an unresponsive request without an automatic resubmission', { timeout: 500 }, async () => {
  let calls = 0;
  let signal;
  const client = create({ timeoutMs: 5, fetch: async (_url, init) => { calls++; signal = init.signal; return new Promise(() => {}); } });
  const result = await client.submit(TOKEN, SESSION);
  assert.equal(result.status, 'error');
  assert.equal(result.failure.code, 'TEMPORARY_FAILURE');
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
});

test('claim client bounds retained in-flight entries without evicting an active request', async () => {
  let release;
  let calls = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const client = create({ maxEntries: 1, fetch: async () => { calls++; await waiting; return Response.json(SUCCESS); } });
  const first = client.submit(TOKEN, SESSION);
  const next = client.submit('synthetic_other_claim', SESSION);
  release();
  const [, second] = await Promise.all([first, next]);
  assert.equal(second.status, 'error');
  assert.equal(second.failure.code, 'TEMPORARY_FAILURE');
  assert.equal(calls, 1);
});

test('claim client sends the token only in the same-origin POST body, never the URL', async () => {
  let sent;
  const client = create({ fetch: async (url, init) => { sent = { url, init }; return Response.json(SUCCESS); } });
  await client.submit(TOKEN, SESSION);
  assert.equal(sent.url, '/api/tickets/claim');
  assert.equal(sent.init.method, 'POST');
  assert.equal(JSON.parse(sent.init.body).token, TOKEN);
  assert.equal(sent.init.referrerPolicy, 'no-referrer');
  assert.equal(sent.init.cache, 'no-store');
  assert.equal(sent.init.redirect, 'error');
  assert.equal(sent.url.includes(TOKEN), false);
});

for (const [status, code] of [[410, 'EXPIRED'], [404, 'INVALID_OR_USED'], [409, 'ALREADY_CLAIMED'], [409, 'PARTICIPANT_LINK_CONFLICT'], [409, 'ACCOUNT_LINK_CONFLICT'], [503, 'TEMPORARY_FAILURE']]) {
  test(`claim client handles typed ${code} without exposing untrusted response text`, async () => {
    const client = create({ fetch: async () => Response.json({ success: false, code, error: 'synthetic private participant data' }, { status }) });
    const result = await client.submit(TOKEN, SESSION);
    assert.equal(result.status, 'error');
    assert.equal(result.failure.code, code);
    assert.equal(result.failure.error.includes('private participant'), false);
  });
}

test('claim client maps even an unstructured HTTP 401 to authentication required', async () => {
  const client = create({ fetch: async () => new Response('not JSON', { status: 401 }) });
  const result = await client.submit(TOKEN, SESSION);
  assert.equal(result.failure.code, 'AUTH_REQUIRED');
});

for (const response of [() => Response.json({}), () => Response.json({ success: true }), () => new Response('not JSON'), () => Response.json(SUCCESS, { status: 500 })]) {
  test('claim client rejects malformed or status-inconsistent responses', async () => {
    const client = create({ fetch: async () => response() });
    assert.equal((await client.submit(TOKEN, SESSION)).failure.code, 'TEMPORARY_FAILURE');
  });
}

test('claim client treats network failures as ambiguous and does not automatically retry', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; throw new Error('synthetic private network detail'); } });
  const result = await client.submit(TOKEN, SESSION);
  assert.equal(result.failure.code, 'TEMPORARY_FAILURE');
  assert.equal(result.failure.error.includes('private'), false);
  assert.equal(calls, 1);
});

test('claim client prevents any request for invalid tokens or missing authentication', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; return Response.json(SUCCESS); } });
  assert.equal((await client.submit('invalid/token', SESSION)).failure.code, 'INVALID_REQUEST');
  assert.equal((await client.submit(TOKEN, null)).failure.code, 'AUTH_REQUIRED');
  assert.equal(calls, 0);
});

test('pending same-user claims join across JWTs and clear without consuming another budget slot', async () => {
  let release;
  let calls = 0;
  const client = create({ maxEntries: 1, fetch: async () => { calls++; return new Promise(resolve => { release = resolve; }); } });
  const first = client.submit(TOKEN, SESSION);
  client.clear();
  const fresh = { ...SESSION, access_token: 'synthetic-refreshed' };
  const follower = client.submit(TOKEN, fresh);
  const blocked = await client.submit('synthetic_other_claim', SESSION);
  assert.equal(calls, 1);
  assert.equal(blocked.failure.code, 'TEMPORARY_FAILURE');
  release(Response.json(SUCCESS));
  assert.equal((await first).status, 'success');
  assert.equal((await follower).status, 'success');
  const next = client.submit(TOKEN, SESSION);
  assert.equal(calls, 2, 'clear invalidates receipt caching even when a pending follower joins');
  release(Response.json(SUCCESS));
  await next;
});

test('old 401 cleanup precedes explicit fresh-context retries, which still coalesce', async () => {
  let release;
  let calls = 0;
  const client = create({ fetch: async () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { release = resolve; });
    return Response.json(SUCCESS);
  } });
  const original = client.submit(TOKEN, SESSION);
  const fresh = { ...SESSION, access_token: 'synthetic-refreshed' };
  const followers = [client.submit(TOKEN, fresh), client.submit(TOKEN, fresh)].map(async pending => {
    const rejection = await pending;
    assert.equal(rejection.failure.code, 'AUTH_REQUIRED');
    assert.equal(rejection.authContextChanged, true);
    assert.equal(JSON.stringify(rejection).includes(SESSION.access_token), false);
    return client.submit(TOKEN, fresh);
  });
  assert.equal(calls, 1);
  release(new Response(null, { status: 401 }));
  assert.equal((await original).failure.code, 'AUTH_REQUIRED');
  const results = await Promise.all(followers);
  assert.ok(results.every(result => result.status === 'success'));
  assert.equal(calls, 2, 'followers must join one fresh POST, not the settled old rejection');
});

test('completed receipts remain scoped to the exact access token for the same user', async () => {
  let calls = 0;
  const client = create({ fetch: async () => { calls++; return Response.json(SUCCESS); } });
  await client.submit(TOKEN, SESSION);
  const result = await client.submit(TOKEN, { ...SESSION, access_token: 'synthetic-refreshed' });
  assert.equal(calls, 2);
  assert.equal(result.receipt, 'claimed');
});

test('pending claims never join another user even if the access token is identical', async () => {
  const releases = [];
  const client = create({ fetch: async () => new Promise(resolve => releases.push(resolve)) });
  const first = client.submit(TOKEN, SESSION);
  const other = client.submit(TOKEN, { ...SESSION, user: { id: 'synthetic-other-user' } });
  assert.equal(releases.length, 2);
  releases[0](Response.json(SUCCESS));
  releases[1](new Response(null, { status: 401 }));
  assert.equal((await first).status, 'success');
  assert.equal((await other).failure.code, 'AUTH_REQUIRED');
});

test('clearing a client prevents an old in-flight receipt from reappearing in its cache', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const client = create({ fetch: async () => { calls++; await gate; return Response.json(SUCCESS); } });
  const pending = client.submit(TOKEN, SESSION);
  client.clear();
  release();
  await pending;
  const next = await client.submit(TOKEN, SESSION);
  assert.equal(next.receipt, 'claimed');
  assert.equal(calls, 2);
});
