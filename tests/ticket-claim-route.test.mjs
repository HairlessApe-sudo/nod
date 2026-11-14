import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadClaimRoute } from './helpers/load-claim-route.mjs';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const contract = loadTsModule('lib/ticket-claim-contract.ts').module;
const failure = code => JSON.parse(JSON.stringify(contract.claimFailure(code)));

const ACTOR = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const TOKEN = 'fixture-claim-token-not-a-real-secret';
const RESULT = {
  success: true,
  ticket: {
    id: '00000000-0000-4000-8000-000000000003',
    ticket_number: 1,
    event: { id: 'fixture-event', name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
    player: { id: 'fixture-person', first_name: 'Fixture', last_name: 'Player', email: 'fixture@example.invalid' },
  },
};

function fixture({ user = { id: ACTOR }, authError = null, rpcResult = { data: RESULT, error: null }, authFailure = null, rpcFailure = null } = {}) {
  const calls = [];
  const admin = {
    auth: { getUser: async (token) => {
      calls.push({ method: 'getUser', token });
      if (authFailure) throw authFailure;
      return { data: { user }, error: authError };
    } },
    rpc: async (name, args) => {
      calls.push({ method: 'rpc', name, args: JSON.parse(JSON.stringify(args)) });
      if (rpcFailure) throw rpcFailure;
      return rpcResult;
    },
    from: () => { throw new Error('Claim route must not perform split table reads/writes'); },
  };
  return { ...loadClaimRoute(admin), calls };
}

function request(body = { token: TOKEN }, authorization = 'Bearer fixture-session') {
  return new Request('https://nod.example.invalid/api/tickets/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify(body),
  });
}

test('valid claim uses one transactional RPC with verified actor and hash, never an arbitrary person UUID', async () => {
  const { POST, calls } = fixture();
  const response = await POST(request({ token: TOKEN, userId: OTHER, personId: OTHER }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(contract.normalizeClaimSuccess(RESULT))));
  assert.deepEqual(calls, [
    { method: 'getUser', token: 'fixture-session' },
    { method: 'rpc', name: 'claim_ticket_for_user', args: {
      p_user_id: ACTOR,
      p_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
    } },
  ]);
});

test('expired claim is denied with its established HTTP status, without leaking database details', async () => {
  const { POST, logs } = fixture({ rpcResult: {
    data: null,
    error: { code: 'NOD03', message: 'private database diagnostic', details: TOKEN },
  } });
  const response = await POST(request());
  assert.equal(response.status, 410);
  assert.deepEqual(await response.json(), failure('EXPIRED'));
  assert.equal(JSON.stringify(logs).includes(TOKEN), false);
  assert.equal(JSON.stringify(logs).includes('private database diagnostic'), false);
});

for (const [code, status, publicCode] of [
  ['NOD01', 404, 'INVALID_OR_USED'],
  ['NOD02', 409, 'ALREADY_CLAIMED'],
  ['NOD04', 404, 'PROFILE_NOT_FOUND'],
  ['NOD05', 409, 'ACCOUNT_LINK_CONFLICT'],
  ['NOD06', 409, 'CLAIM_NOT_AVAILABLE'],
  ['NOD07', 409, 'CLAIM_CONFLICT'],
  ['23505', 409, 'PARTICIPANT_LINK_CONFLICT'],
  ['PGRST202', 503, 'TEMPORARY_FAILURE'],
  ['42883', 503, 'TEMPORARY_FAILURE'],
  ['42501', 503, 'TEMPORARY_FAILURE'],
]) {
  test(`database refusal ${code} remains a denial rather than a successful claim`, async () => {
    const { POST, logs } = fixture({ rpcResult: {
      data: null, error: { code, message: 'private diagnostic', details: TOKEN },
    } });
    const response = await POST(request());
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), failure(publicCode));
    assert.equal(JSON.stringify(logs).includes(TOKEN), false);
  });
}

test('missing authorization cannot reach Auth or the ownership RPC', async () => {
  const { POST, calls } = fixture();
  assert.equal((await POST(request({ token: TOKEN }, null))).status, 401);
  assert.deepEqual(calls, []);
});

test('invalid session cannot reach the ownership RPC', async () => {
  const { POST, calls } = fixture({ user: null, authError: { message: 'fixture expired session' } });
  assert.equal((await POST(request())).status, 401);
  assert.equal(calls.filter(c => c.method === 'rpc').length, 0);
});

for (const body of [null, {}, { token: 7 }, { token: '' }, { token: ' '.repeat(10) }, { token: 'x'.repeat(1025) }]) {
  test(`malformed token input ${JSON.stringify(body).slice(0, 40)} cannot reach the RPC`, async () => {
    const { POST, calls } = fixture();
    assert.equal((await POST(request(body))).status, 400);
    assert.equal(calls.filter(c => c.method === 'rpc').length, 0);
  });
}

test('malformed JSON cannot reach the RPC', async () => {
  const { POST, calls } = fixture();
  const req = new Request('https://nod.example.invalid/api/tickets/claim', {
    method: 'POST', headers: { Authorization: 'Bearer fixture-session' }, body: '{',
  });
  assert.equal((await POST(req)).status, 400);
  assert.equal(calls.filter(c => c.method === 'rpc').length, 0);
});

test('concurrent unauthorized attempts cannot supply their chosen identity to the RPC', async () => {
  const { POST, calls } = fixture({ rpcResult: { data: null, error: { code: 'NOD05' } } });
  const responses = await Promise.all(Array.from({ length: 5 }, () => POST(request({ token: TOKEN, personId: OTHER, userId: OTHER }))));
  assert.ok(responses.every(r => r.status === 409));
  const rpcs = calls.filter(c => c.method === 'rpc');
  assert.equal(rpcs.length, 5);
  assert.ok(rpcs.every(c => c.args.p_user_id === ACTOR && !('p_person_id' in c.args)));
});

test('repeated consumed token remains a denial', async () => {
  const { POST } = fixture({ rpcResult: { data: null, error: { code: 'NOD01' } } });
  for (let i = 0; i < 3; i++) assert.equal((await POST(request())).status, 404);
});

for (const data of [null, false, 'invalid', {}, [], { success: false }, { success: true }, { success: true, ticket: {} }, { success: true, ticket: [] }, { success: true, ticket: { id: '' } }, { success: true, ticket: { id: 7 } }]) {
  test(`malformed RPC success payload ${JSON.stringify(data)} fails closed`, async () => {
    const { POST } = fixture({ rpcResult: { data, error: null } });
    const response = await POST(request());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), failure('TEMPORARY_FAILURE'));
  });
}

test('Auth error overrides any accompanying user and never calls the RPC', async () => {
  const { POST, calls } = fixture({ authError: { message: 'synthetic Auth error' } });
  assert.equal((await POST(request())).status, 401);
  assert.equal(calls.filter(c => c.method === 'rpc').length, 0);
});

for (const stage of ['authFailure', 'rpcFailure']) {
  test(`thrown ${stage} is sanitized and cannot cause a split-write retry`, async () => {
    const { POST, calls, logs } = fixture({ [stage]: new Error(`synthetic private failure ${TOKEN}`) });
    const response = await POST(request());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), failure('TEMPORARY_FAILURE'));
    assert.equal(JSON.stringify(logs).includes(TOKEN), false);
    assert.equal(calls.filter(c => c.method === 'rpc').length, stage === 'authFailure' ? 0 : 1);
  });
}

test('an RPC error overrides accompanying success data without returning it', async () => {
  const { POST } = fixture({ rpcResult: { data: RESULT, error: { code: 'NOD05' } } });
  const response = await POST(request());
  assert.equal(response.status, 409);
  assert.equal('ticket' in await response.json(), false);
});

test('token whitespace is normalized before hashing, without forwarding raw token fields', async () => {
  const { POST, calls } = fixture();
  assert.equal((await POST(request({ token: `  ${TOKEN}  `, p_user_id: OTHER, claimed_by: OTHER }))).status, 200);
  assert.deepEqual(calls.find(c => c.method === 'rpc').args, {
    p_user_id: ACTOR, p_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
  });
});

test('unrecognized error codes fail closed even when they name Object prototype properties', async () => {
  const { POST } = fixture({ rpcResult: { data: null, error: { code: 'toString' } } });
  assert.equal((await POST(request())).status, 503);
});
