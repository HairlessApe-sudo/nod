import assert from 'node:assert/strict';
import test from 'node:test';
import { loadClaimRoute } from './helpers/load-claim-route.mjs';
import { hashToken, ownershipTransactionModel } from './helpers/ownership-transaction-model.mjs';

// These are mocked transaction SCENARIOS against the actual HTTP route, not
// executions of the proposed SQL. See the future local integration runbook.
const A = '00000000-0000-4000-8000-000000000101';
const B = '00000000-0000-4000-8000-000000000102';
const P1 = '00000000-0000-4000-8000-000000000201';
const P2 = '00000000-0000-4000-8000-000000000202';
const T1 = '00000000-0000-4000-8000-000000000301';
const T2 = '00000000-0000-4000-8000-000000000302';
const TOKEN1 = 'synthetic-model-claim-one';
const TOKEN2 = 'synthetic-model-claim-two';

function scenario({ linkedA = null, linkedB = null, sameHolder = false, checkpoint } = {}) {
  const clock = { value: 1700000000000 };
  const model = ownershipTransactionModel({
    profiles: [
      { id: A, person_id: linkedA, full_name: 'Fixture A', phone: null },
      { id: B, person_id: linkedB, full_name: 'Fixture B', phone: null },
    ],
    tickets: [
      { id: T1, holder_id: P1, ticket_number: 1, claim_token_hash: hashToken(TOKEN1), claim_token_created_at: clock.value, claim_token_expires_at: clock.value + 60000, claimed_at: null, claimed_by: null },
      { id: T2, holder_id: sameHolder ? P1 : P2, ticket_number: 2, claim_token_hash: hashToken(TOKEN2), claim_token_created_at: clock.value, claim_token_expires_at: clock.value + 60000, claimed_at: null, claimed_by: null },
    ],
    now: () => clock.value,
    checkpoint,
  });
  return { ...model, ...loadClaimRoute(model.admin), clock };
}

function req(actor = A, token = TOKEN1) {
  return new Request('https://fixture.example.invalid/api/tickets/claim', {
    method: 'POST',
    headers: { Authorization: `Bearer fixture-session:${actor}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

const profile = (model, id) => model.snapshot().profiles.find(p => p.id === id);
const ticket = (model, id) => model.snapshot().tickets.find(t => t.id === id);

test('MODEL: ordinary profile allowlist preserves identity and rejects cross-user edits', () => {
  const model = scenario({ linkedA: P1 });
  assert.equal(model.updateBrowserProfile(A, A, { full_name: 'Edited fixture', phone: 'synthetic' }), 1);
  assert.equal(profile(model, A).person_id, P1);
  assert.equal(profile(model, A).full_name, 'Edited fixture');
  assert.equal(model.updateBrowserProfile(A, B, { full_name: 'Forbidden' }), 0);
  assert.equal(profile(model, B).full_name, 'Fixture B');
});

for (const changes of [{ person_id: P2 }, { person_id: null }, { id: B }, { active: false }, { created_at: 'fixture' }, { updated_at: 'fixture' }]) {
  test(`MODEL: protected browser profile update ${Object.keys(changes)[0]} is denied without mutations`, () => {
    const model = scenario({ linkedA: P1 });
    const before = model.snapshot();
    assert.throws(() => model.updateBrowserProfile(A, A, changes), { code: '42501' });
    assert.deepEqual(model.snapshot(), before);
  });
}

test('MODEL: browser cannot call either participant linkage RPC', async () => {
  const model = scenario();
  const before = model.snapshot();
  for (const name of ['link_my_profile_to_person', 'claim_ticket_for_user']) {
    const result = await model.admin.rpc(name, { p_user_id: A, p_token_hash: hashToken(TOKEN1) }, { role: 'authenticated' });
    assert.equal(result.error.code, '42501');
  }
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL: valid claim commits the profile and ticket together and consumes its hash', async () => {
  const model = scenario();
  assert.equal((await model.POST(req())).status, 200);
  assert.equal(profile(model, A).person_id, P1);
  assert.equal(ticket(model, T1).claimed_by, A);
  assert.equal(ticket(model, T1).claim_token_hash, null);
  assert.equal(ticket(model, T1).claim_token_expires_at, null);
  assert.ok(ticket(model, T1).claimed_at);
  assert.equal(model.trace.filter(t => t.action === 'commit').length, 1);
});

test('MODEL: expired and invalid tokens leave both records untouched', async () => {
  const model = scenario();
  const before = model.snapshot();
  model.clock.value += 60001;
  assert.equal((await model.POST(req(A, TOKEN1))).status, 410);
  assert.equal((await model.POST(req(A, 'synthetic-invalid-token'))).status, 404);
  assert.deepEqual(model.snapshot(), before);
});

test('MODEL: repeated claim cannot mutate or reassign an already claimed ticket', async () => {
  const model = scenario();
  assert.equal((await model.POST(req())).status, 200);
  const afterFirstClaim = model.snapshot();
  assert.equal((await model.POST(req())).status, 404);
  assert.equal((await model.POST(req(B))).status, 404);
  assert.deepEqual(model.snapshot(), afterFirstClaim);
});

test('MODEL: two accounts contending for one token produce one atomic success', async () => {
  const model = scenario();
  const responses = await Promise.all([model.POST(req(A)), model.POST(req(B))]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 404]);
  const owners = model.snapshot().profiles.filter(p => p.person_id === P1);
  assert.equal(owners.length, 1);
  assert.equal(ticket(model, T1).claimed_by, owners[0].id);
  assert.equal(model.trace.filter(t => t.action === 'commit').length, 1);
});

test('MODEL: one account racing different holders cannot overwrite its winning association', async () => {
  const model = scenario();
  const responses = await Promise.all([model.POST(req(A, TOKEN1)), model.POST(req(A, TOKEN2))]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const claimed = model.snapshot().tickets.filter(t => t.claimed_at !== null);
  assert.equal(claimed.length, 1);
  assert.equal(profile(model, A).person_id, claimed[0].holder_id);
});

test('MODEL: two accounts with distinct tokens for one holder cannot both establish ownership', async () => {
  const model = scenario({ sameHolder: true });
  const responses = await Promise.all([model.POST(req(A, TOKEN1)), model.POST(req(B, TOKEN2))]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.equal(model.snapshot().profiles.filter(p => p.person_id === P1).length, 1);
  assert.equal(model.snapshot().tickets.filter(t => t.claimed_at !== null).length, 1);
});

test('MODEL: an existing matching legitimate link survives another valid claim', async () => {
  const model = scenario({ linkedA: P1, linkedB: P2 });
  const originalProfiles = model.snapshot().profiles;
  assert.equal((await model.POST(req())).status, 200);
  assert.deepEqual(model.snapshot().profiles, originalProfiles);
});

test('MODEL: claim cannot steal an existing link or consume its token on failure', async () => {
  const model = scenario({ linkedB: P1 });
  const before = model.snapshot();
  assert.equal((await model.POST(req())).status, 409);
  assert.deepEqual(model.snapshot(), before);
});

for (const stage of ['afterProfileUpdate', 'beforeCommit']) {
  test(`MODEL: injected ${stage} failure returns a safe error and rolls back both records`, async () => {
    const model = scenario({ checkpoint: async current => {
      if (current === stage) throw new Error('synthetic private database failure');
    } });
    const before = model.snapshot();
    const response = await model.POST(req());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      success: false, code: 'TEMPORARY_FAILURE',
      error: 'We could not confirm your claim. Check your account before trying again.',
    });
    assert.deepEqual(model.snapshot(), before);
    assert.equal(JSON.stringify(model.logs).includes('synthetic private database failure'), false);
    assert.equal(model.trace.filter(t => t.action === 'commit').length, 0);
  });
}

test('MODEL: expiry between staged profile update and token consumption rolls ownership back', async () => {
  let model;
  model = scenario({ checkpoint: async stage => {
    if (stage === 'afterProfileUpdate') model.clock.value += 60001;
  } });
  const before = model.snapshot();
  assert.equal((await model.POST(req())).status, 409);
  assert.deepEqual(model.snapshot(), before);
});
