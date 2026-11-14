import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

// Full LOCAL/MOCKED module pipeline. No real Auth, ticket, account or DB exists.
const TOKEN = 'synthetic_pipeline_claim';
const SESSION = { access_token: 'synthetic-pipeline-session', user: { id: 'synthetic-pipeline-user' } };
function storageFixture() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('MOCKED explicit clicks keep one in-flight claim across disposed and remounted journeys', async () => {
  const { createClaimClient } = loadTsModule('lib/ticket-claim-client.ts').module;
  const { createClaimJourney } = loadTsModule('lib/ticket-claim-flow.ts').module;
  let release;
  let requests = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const client = createClaimClient({ fetch: async () => {
    requests++;
    await gate;
    return Response.json({ success: true, ticket: { ticket_number: 12,
      event: { name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
      player: { first_name: 'Fixture', last_name: 'Participant' },
    } });
  } });
  const firstStates = [];
  const secondStates = [];
  const common = { token: TOKEN, getSession: async () => ({ data: { session: SESSION }, error: null }), submit: client.submit };
  const first = createClaimJourney({ ...common, publish: s => firstStates.push(s) });
  await first.run();
  assert.equal(requests, 0);
  const firstRun = first.confirm();
  await Promise.resolve();
  first.dispose();
  const second = createClaimJourney({ ...common, publish: s => secondStates.push(s) });
  await second.run();
  assert.equal(requests, 1, 'remount alone cannot submit or join');
  const secondRun = second.confirm();
  release();
  await Promise.all([firstRun, secondRun]);
  assert.equal(requests, 1);
  assert.equal(firstStates.some(s => s.status === 'success'), false);
  assert.equal(secondStates.at(-1).status, 'success');
});

for (const mode of ['login', 'signup']) {
  test(`MOCKED journey preserves ${mode} return and waits for explicit confirmation before RPC`, async () => {
    const returns = loadTsModule('lib/claim-auth-return.ts').module;
    const authFlow = loadTsModule('lib/claim-auth-flow.ts').module;
    const { createClaimClient } = loadTsModule('lib/ticket-claim-client.ts').module;
    const { createClaimJourney } = loadTsModule('lib/ticket-claim-flow.ts').module;
    let currentSession = null;
    let rpcCalls = 0;
    const admin = {
      auth: { getUser: async bearer => ({ data: { user: bearer === SESSION.access_token ? SESSION.user : null }, error: null }) },
      rpc: async (name, args) => {
        rpcCalls++;
        assert.equal(name, 'claim_ticket_for_user');
        assert.equal(args.p_user_id, SESSION.user.id);
        assert.equal(args.p_token_hash, crypto.createHash('sha256').update(TOKEN).digest('hex'));
        return { error: null, data: { success: true, ticket: {
          id: 'synthetic-private-ticket', ticket_number: 12,
          event: { id: 'synthetic-private-event', name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
          player: { id: 'synthetic-private-person', first_name: 'Fixture', last_name: 'Participant', email: 'private@example.invalid' },
        } } };
      },
      from: () => { throw new Error('Privileged split operations are forbidden'); },
    };
    const { POST } = loadTsModule('app/api/tickets/claim/route.ts', {
      crypto, '@/lib/supabase-admin': { supabaseAdmin: admin },
      'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    }).module;
    const client = createClaimClient({ fetch: async (url, init) => POST(new Request('https://fixture.example.invalid' + url, init)) });
    const states = [];
    const getSession = async () => ({ data: { session: currentSession }, error: null });
    const beforeLogin = createClaimJourney({ token: TOKEN, getSession, submit: client.submit, publish: state => states.push(state) });
    await beforeLogin.run();
    assert.equal(states.at(-1).status, 'auth_required');
    assert.equal(rpcCalls, 0);
    beforeLogin.dispose();

    const storage = storageFixture();
    const target = '/claim-ticket?' + new URLSearchParams({ token: TOKEN });
    const handle = returns.rememberClaimReturn(storage, target, Date.now(), () => '00000000-0000-4000-8000-000000000777');
    assert.equal(returns.authReturnHref(mode === 'login' ? '/login' : '/signup', handle).includes(TOKEN), false);
    const authenticate = async args => {
      if (mode === 'signup') assert.deepEqual(JSON.parse(JSON.stringify(args.options)), { data: { full_name: 'Fixture' } });
      else assert.equal(args.options, undefined);
      assert.deepEqual({ email: args.email, password: args.password }, { email: 'fixture@example.invalid', password: 'synthetic-only-password' });
      currentSession = SESSION;
      return { data: { session: SESSION, user: SESSION.user }, error: null };
    };
    const auth = { signInWithPassword: authenticate, signUp: authenticate };
    const credentials = { email: 'fixture@example.invalid', password: 'synthetic-only-password' };
    const result = mode === 'login'
      ? await authFlow.signInForClaim(auth, credentials, storage, handle)
      : await authFlow.signUpForClaim(auth, { ...credentials, name: 'Fixture' }, storage, handle);
    assert.equal(result.kind, 'authenticated');
    assert.equal(result.target, target);
    const resumedToken = new URL(result.target, 'https://fixture.example.invalid').searchParams.get('token');
    const resumed = createClaimJourney({ token: resumedToken, getSession, submit: client.submit, publish: state => states.push(state) });
    await Promise.all([resumed.run(), resumed.run()]);
    assert.equal(states.at(-1).status, 'ready');
    assert.equal(rpcCalls, 0, 'authentication return and effects cannot claim');
    await Promise.all([resumed.confirm(), resumed.confirm()]);
    assert.equal(states.at(-1).status, 'success');
    assert.equal(states.at(-1).ticket.event.name, 'Fixture event');
    assert.equal(states.at(-1).ticket.player.last_name, 'Participant');
    assert.equal(JSON.stringify(states).includes('private'), false);
    assert.equal(rpcCalls, 1);
    await resumed.run();
    assert.equal(states.at(-1).receipt, 'claimed', 'read-only session checks leave the confirmation untouched');
    resumed.dispose();
    const revisited = createClaimJourney({ token: resumedToken, getSession, submit: client.submit, publish: state => states.push(state) });
    await revisited.run();
    assert.equal(states.at(-1).status, 'ready');
    assert.equal(rpcCalls, 1);
    await revisited.confirm();
    assert.equal(states.at(-1).receipt, 'already_claimed_self');
    assert.equal(rpcCalls, 1);
  });
}
