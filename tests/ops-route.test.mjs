import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const ACTOR = '10000000-0000-4000-8000-000000000001', EVENT = '20000000-0000-4000-8000-000000000001', OTHER = '30000000-0000-4000-8000-000000000001';
const TOKEN = Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url') + '.sig';

function fixture({ env = { NODE_ENV: 'development' }, caps = ['checkin'], capError = null, opError = null, data = { success: true, result: 'checked_in' } } = {}) {
  const calls = [];
  const supabaseAdmin = {
    auth: { getUser: async () => { calls.push('auth'); return { data: { user: { id: ACTOR } }, error: null }; } },
    from() { throw new Error('Direct table access forbidden'); },
    rpc: async (name, args) => { calls.push({ name, args }); return name === 'nod_ops_capabilities' ? { data: { success: true, contract: 'nod-event-ops-v1', capabilities: caps }, error: capError } : { data, error: opError }; },
  };
  const mocks = { 'server-only': {}, 'next/server': { NextResponse: { json: (b, o) => Response.json(b, o) } }, '@/lib/supabase-admin': { supabaseAdmin } };
  const globals = { Buffer, TextDecoder, process: { env } };
  return { route: loadTsModule('app/api/admin/ops/[...path]/route.ts', mocks, globals).module, account: loadTsModule('app/api/account/tickets/route.ts', mocks, globals).module, waitlist: loadTsModule('app/api/waitlist/route.ts', mocks, globals).module, calls };
}
const req = (method, path, { body, bearer = TOKEN, origin = 'https://nod.example.invalid' } = {}) => new Request('https://nod.example.invalid/api/' + path,
  { method, headers: { ...(origin ? { Origin: origin } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const ctx = p => ({ params: Promise.resolve({ path: p.split('/') }) });
const opCalls = f => JSON.parse(JSON.stringify(f.calls.filter(c => typeof c === 'object' && c.name !== 'nod_ops_capabilities')));

test('operations reads without a bearer token are rejected before any lookup', async () => {
  const f = fixture();
  const r = await f.route.GET(req('GET', `admin/ops/events/${EVENT}/participants`, { bearer: null }), ctx(`events/${EVENT}/participants`));
  assert.equal(r.status, 401); assert.equal(f.calls.length, 0);
});

test('the actor id always comes from verified Auth, never from the request', async () => {
  const f = fixture();
  const r = await f.route.POST(req('POST', `admin/ops/events/${EVENT}/checkin`, { body: { reference: '1042' } }), ctx(`events/${EVENT}/checkin`));
  assert.equal(r.status, 200);
  assert.deepEqual(opCalls(f), [{ name: 'nod_ops_checkin', args: { p_actor_id: ACTOR, p_event_id: EVENT, p_reference: '1042' } }]);
  const g = fixture();
  const bad = await g.route.POST(req('POST', `admin/ops/events/${EVENT}/checkin`, { body: { reference: '1042', p_actor_id: OTHER } }), ctx(`events/${EVENT}/checkin`));
  assert.equal(bad.status, 400); assert.equal(opCalls(g).length, 0);
});

test('production writes work through verified Auth, and cross-origin writes are refused', async () => {
  const prod = fixture({ env: { NODE_ENV: 'production' } });
  assert.equal((await prod.route.POST(req('POST', `admin/ops/events/${EVENT}/checkin`, { body: { reference: '1' } }), ctx(`events/${EVENT}/checkin`))).status, 200);
  assert.ok(prod.calls.includes('auth'));
  const cross = fixture({ env: { NODE_ENV: 'production' } });
  assert.equal((await cross.route.POST(req('POST', `admin/ops/events/${EVENT}/checkin`, { body: { reference: '1' }, origin: 'https://evil.example' }), ctx(`events/${EVENT}/checkin`))).status, 403);
  assert.equal(cross.calls.length, 0);
});

test('users without any staff capability are forbidden; database errors are not exposed', async () => {
  const f = fixture({ capError: { code: 'NOD80', message: 'internal detail' } });
  const r = await f.route.GET(req('GET', 'admin/ops/orders'), ctx('orders'));
  assert.equal(r.status, 403); assert.equal(opCalls(f).length, 0);
  const g = fixture({ opError: { code: 'XX000', message: 'relation nod_ops_private.audit_log does not exist' } });
  const e = await g.route.GET(req('GET', 'admin/ops/orders'), ctx('orders'));
  assert.equal(e.status, 503); assert.doesNotMatch(await e.text(), /relation|nod_ops_private/);
  for (const [code, status] of [['NOD80', 403], ['NOD81', 400], ['NOD82', 409], ['NOD83', 404]]) {
    const h = fixture({ opError: { code } });
    assert.equal((await h.route.GET(req('GET', `admin/ops/orders/${EVENT}`), ctx(`orders/${EVENT}`))).status, status);
  }
});

test('invalid paths, queries and bodies never reach the database', async () => {
  for (const [method, path, body, status] of [['GET', 'orders?filter=everything', undefined, 400], ['GET', 'orders?page=0', undefined, 400], ['GET', 'orders?admin=1', undefined, 400],
    ['GET', `events/not-a-uuid/participants`, undefined, 404], ['GET', `events/${EVENT}/secrets`, undefined, 404],
    ['POST', `events/${EVENT}/schedule`, { entry: { title: 'x' } }, 400], ['POST', `events/${EVENT}/assign`, { ticketId: EVENT }, 400], ['POST', `tickets/${EVENT}/checkin-undo`, { reason: 'x' }, 400]]) {
    const f = fixture();
    const [p, q] = path.split('?');
    const r = await f.route[method](req(method, 'admin/ops/' + path, { body }), ctx(p));
    assert.equal(r.status, status, `${method} ${path}`); assert.equal(opCalls(f).length, 0, path); void q;
  }
});

test('participant self-service uses the verified user id and rejects unknown fields', async () => {
  const f = fixture({ data: { success: true, tickets: [] } });
  assert.equal((await f.account.GET(req('GET', 'account/tickets'))).status, 200);
  assert.deepEqual(opCalls(f), [{ name: 'nod_participant_tickets', args: { p_user_id: ACTOR } }]);
  const g = fixture();
  const r = await g.account.PATCH(req('PATCH', 'account/tickets', { body: { ticketId: EVENT, fields: { firstName: 'A', lastName: 'B', dietaryConfirmed: false, holderId: OTHER } } }));
  assert.equal(r.status, 400); assert.equal(opCalls(g).length, 0);
});

test('waitlist responses do not reveal existing registrations and cross-origin posts are refused', async () => {
  const f = fixture({ data: { success: true, result: 'registered' } });
  const r = await f.waitlist.POST(req('POST', 'waitlist', { body: { eventId: EVENT, email: 'fan@example.invalid', name: 'Fan' } }));
  assert.deepEqual(await r.json(), { success: true, result: 'registered' });
  const p = fixture({ env: { NODE_ENV: 'production' } });
  assert.equal((await p.waitlist.POST(req('POST', 'waitlist', { body: { eventId: EVENT, email: 'fan@example.invalid', name: 'Fan' }, origin: 'https://evil.example' }))).status, 403);
  assert.equal(p.calls.length, 0);
});

test('archive takes only a boolean and passes the verified actor', async () => {
  const f = fixture();
  const r = await f.route.POST(req('POST', `admin/ops/events/${EVENT}/archive`, { body: { archived: true } }), ctx(`events/${EVENT}/archive`));
  assert.equal(r.status, 200);
  assert.deepEqual(opCalls(f), [{ name: 'nod_ops_archive_event', args: { p_actor_id: ACTOR, p_event_id: EVENT, p_archived: true } }]);
  for (const body of [{ archived: 'yes' }, { archived: true, status: 'draft' }, {}]) {
    const g = fixture();
    assert.equal((await g.route.POST(req('POST', `admin/ops/events/${EVENT}/archive`, { body }), ctx(`events/${EVENT}/archive`))).status, 400);
    assert.equal(opCalls(g).length, 0);
  }
});
