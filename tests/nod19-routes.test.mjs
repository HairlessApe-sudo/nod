import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const TOKEN = 'ab'.repeat(32);
const J = v => JSON.parse(JSON.stringify(v));
function load(path, { data = { success: true, ticket: { ticketNumber: 1 } }, error = null, env = {} } = {}) {
  const calls = [];
  const supabaseAdmin = { rpc: async (name, args) => { calls.push({ name, args }); return { data: typeof data === 'function' ? data(name) : data, error }; }, from() { throw new Error('no direct table access'); } };
  const mocks = { 'node:crypto': crypto, 'server-only': {}, 'next/server': { NextResponse: { json: (b, o) => Response.json(b, o) } }, '@/lib/supabase-admin': { supabaseAdmin } };
  return { module: loadTsModule(path, mocks, { Buffer, TextDecoder, process: { env }, fetch: async () => { calls.push('fetch'); return new Response('{}', { status: 200 }); } }).module, calls };
}
const post = (url, body, origin = 'https://nod.example.invalid', headers = {}) => new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...headers }, body: JSON.stringify(body) });

test('guest ticket access sends only the SHA-256 of the token to the database', async () => {
  const f = load('app/api/ticket-access/route.ts');
  const r = await f.module.POST(post('https://nod.example.invalid/api/ticket-access', { token: TOKEN }));
  assert.equal(r.status, 200);
  assert.deepEqual(J(f.calls), [{ name: 'nod_guest_ticket', args: { p_token_hash: crypto.createHash('sha256').update(TOKEN).digest('hex') } }]);
  assert.equal(JSON.stringify(f.calls).includes(TOKEN), false);
});

test('guest ticket access rejects malformed tokens, extra fields and cross-origin posts before any lookup', async () => {
  for (const [body, origin, status] of [[{ token: 'short' }, undefined, 400], [{ token: TOKEN, ticketId: 'x' }, undefined, 400], [{ token: TOKEN }, 'https://evil.example', 403],
    [{ token: TOKEN, fields: { firstName: 'A', lastName: 'B', dietaryConfirmed: false, holderId: 'x' } }, undefined, 400]]) {
    const f = load('app/api/ticket-access/route.ts');
    assert.equal((await f.module.POST(post('https://nod.example.invalid/api/ticket-access', body, origin))).status, status);
    assert.equal(f.calls.length, 0);
  }
  const g = load('app/api/ticket-access/route.ts', { data: null, error: { code: 'NOD83', message: 'internal' } });
  const r = await g.module.POST(post('https://nod.example.invalid/api/ticket-access', { token: TOKEN }));
  assert.equal(r.status, 404); assert.doesNotMatch(await r.text(), /internal|NOD83/);
});

test('notification cron requires the secret and never sends email while delivery is disabled', async () => {
  const secret = 'x'.repeat(32);
  const data = name => name === 'nod_claim_outbox' ? { success: true, messages: [{ id: 1, kind: 'registration_reminder', to: 'p@example.invalid', payload: { eventName: 'Test' }, ticketId: null, dedupeKey: 'k' }] } : { success: true, queued: 1, tickets: 0 };
  const f = load('app/api/cron/notifications/route.ts', { data, env: { CRON_SECRET: secret } });
  assert.equal((await f.module.GET(new Request('https://n/api/cron/notifications'))).status, 401);
  assert.equal((await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: 'Bearer wrong' } }))).status, 401);
  assert.equal(f.calls.length, 0);
  const r = await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: `Bearer ${secret}` } }));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual([body.sent, body.suppressed], [0, 1]);
  assert.ok(!f.calls.includes('fetch'), 'no provider call');
  assert.ok(f.calls.some(c => c.name === 'nod_finish_outbox' && c.args.p_status === 'suppressed'));
  assert.ok(f.calls.some(c => c.name === 'nod_purge_expired_dietary' && c.args.p_apply === true));
  const none = load('app/api/cron/notifications/route.ts', { env: {} });
  assert.equal((await none.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: 'Bearer ' } }))).status, 401);
});

test('transactional emails render friendly NOD messages without personal data in subjects', () => {
  const { renderEmail } = loadTsModule('lib/email-templates.ts', {}, { Intl }).module;
  for (const kind of ['registration_reminder', 'event_cancelled', 'event_update', 'waitlist_update']) {
    const m = renderEmail({ kind, payload: { eventName: 'Synthetic <Battle>', eventSlug: 'synthetic', startsAt: '2030-06-01T10:00:00Z', message: 'See you there' }, ticketLink: 'https://nod.example/ticket#t=abc' }, 'https://nod.example');
    assert.ok(m.subject.length > 5); assert.doesNotMatch(m.subject, /Synthetic|@|ticket/i);
    assert.match(m.text, /Nerds of Darts crew/); assert.ok(m.html.includes('Synthetic &lt;Battle&gt;'), 'escaped');
  }
  assert.equal(renderEmail({ kind: 'unknown', payload: {} }, 'https://x'), null);
});

test('new organiser inputs are strict', () => {
  const c = loadTsModule('lib/ops-contract.ts').module;
  assert.ok(c.parseDuplicate({ name: 'Copy', slug: 'copy-2031', startsAt: '2031-01-01T10:00:00+01:00' }));
  for (const bad of [{ name: 'X', slug: 'Bad Slug', startsAt: '2031-01-01T10:00:00Z' }, { name: 'X', slug: 'x', startsAt: '2031-01-01' }, { name: 'X', slug: 'x', startsAt: '2031-01-01T10:00:00Z', endsAt: '2030-01-01T10:00:00Z' }]) assert.equal(c.parseDuplicate(bad), null);
  assert.ok(c.parseExpense({ description: 'Hall', date: '2031-01-01', amountCents: 25000, category: 'venue', estimate: false }));
  for (const amountCents of [10.5, -1, '100', 1e9]) assert.equal(c.parseExpense({ description: 'Hall', date: '2031-01-01', amountCents, category: 'venue', estimate: false }), null);
  assert.equal(c.parseExpense({ description: 'Hall', date: '2031-02-30', amountCents: 1, category: 'venue', estimate: false }), null);
  assert.equal(c.parseNotify({ kind: 'spam', message: 'x' }), null);
  assert.deepEqual(J(c.parseRetention({ until: null, reason: null })), { until: null, reason: null });
  assert.equal(c.parseRetention({ until: '2031-01-01T00:00:00Z', reason: '' }), null);
  assert.equal(c.isTicketToken(TOKEN), true); assert.equal(c.isTicketToken(TOKEN.toUpperCase()), false);
});
