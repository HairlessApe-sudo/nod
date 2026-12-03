import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const TOKEN = 'ab'.repeat(32);
const J = v => JSON.parse(JSON.stringify(v));
function load(path, { data = { success: true, ticket: { ticketNumber: 1 } }, error = null, env = {}, sendMail } = {}) {
  const calls = [];
  const supabaseAdmin = { rpc: async (name, args) => { calls.push({ name, args }); return { data: typeof data === 'function' ? data(name) : data, error }; }, from() { throw new Error('no direct table access'); } };
  const transport = { sendMail: async msg => { calls.push({ smtp: msg }); return sendMail ? sendMail(msg) : { accepted: [msg.to], messageId: msg.messageId }; }, close() { calls.push('smtp-closed'); } };
  const nodemailer = { __esModule: true, default: { createTransport: options => { calls.push({ transport: options }); return transport; } } };
  const mocks = { 'node:crypto': crypto, 'server-only': {}, nodemailer, 'next/server': { NextResponse: { json: (b, o) => Response.json(b, o) } }, '@/lib/supabase-admin': { supabaseAdmin } };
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

test('notification cron requires the secret and, while delivery is disabled, holds messages instead of discarding them', async () => {
  const secret = 'x'.repeat(32);
  const data = name => name === 'nod_sweep_outbox' ? { success: true, pending: 4, expired: 1, cancelled: 2 } : { success: true, queued: 1, tickets: 0 };
  const f = load('app/api/cron/notifications/route.ts', { data, env: { CRON_SECRET: secret, NEXT_PUBLIC_SITE_URL: 'https://nod.example' } });
  assert.equal((await f.module.GET(new Request('https://n/api/cron/notifications'))).status, 401);
  assert.equal((await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: 'Bearer wrong' } }))).status, 401);
  assert.equal(f.calls.length, 0);
  const r = await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: `Bearer ${secret}` } }));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual([body.delivery, body.held, body.expired, body.cancelled, body.sent], ['disabled', 4, 1, 2, 0]);
  assert.ok(!f.calls.includes('fetch'), 'no provider call');
  // Nothing is claimed, finished or suppressed: held messages stay pending for later delivery.
  assert.ok(!f.calls.some(c => c.name === 'nod_claim_outbox' || c.name === 'nod_finish_outbox'));
  assert.ok(f.calls.some(c => c.name === 'nod_sweep_outbox' && typeof c.args.p_now === 'string'));
  assert.ok(f.calls.some(c => c.name === 'nod_purge_expired_dietary' && c.args.p_apply === true));
  const none = load('app/api/cron/notifications/route.ts', { env: {} });
  assert.equal((await none.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: 'Bearer ' } }))).status, 401);
});

const SMTP = { NOD_EMAIL_DELIVERY: 'enabled', NOD_SMTP_HOST: 'mail.nerdsofdarts.nl', NOD_SMTP_PORT: '465', NOD_SMTP_SECURE: 'true', NOD_SMTP_USER: 'info@nerdsofdarts.nl', NOD_SMTP_PASSWORD: 'synthetic-not-real' };

test('notification cron with delivery enabled but no site URL still holds messages', async () => {
  const secret = 'x'.repeat(32);
  const f = load('app/api/cron/notifications/route.ts', { data: { success: true, pending: 1, queued: 0, tickets: 0 }, env: { CRON_SECRET: secret, ...SMTP } });
  const body = await (await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: `Bearer ${secret}` } }))).json();
  assert.equal(body.delivery, 'disabled');
  assert.ok(!f.calls.some(c => c.smtp || c.transport) && !f.calls.some(c => c.name === 'nod_claim_outbox'));
});

test('notification cron with SMTP enabled sends from info@, records each outcome and never resends an uncertain one', async () => {
  const secret = 'x'.repeat(32);
  const messages = [7, 8, 9].map(id => ({ id, kind: 'event_update', to: `p${id}@example.invalid`, payload: { eventName: 'Test', eventSlug: 'test-battle', message: 'Hi' }, ticketId: null, dedupeKey: `event_update:k${id}` }));
  const data = name => name === 'nod_claim_outbox' ? { success: true, messages } : { success: true, queued: 0, tickets: 0 };
  const outcomes = { 'p8@example.invalid': Object.assign(new Error('x'), { code: 'ETIMEDOUT', command: 'DATA' }), 'p9@example.invalid': Object.assign(new Error('x'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }) };
  const f = load('app/api/cron/notifications/route.ts', { data, env: { CRON_SECRET: secret, NEXT_PUBLIC_SITE_URL: 'https://nod.example', ...SMTP },
    sendMail: msg => { if (outcomes[msg.to]) throw outcomes[msg.to]; return { accepted: [msg.to], messageId: msg.messageId }; } });
  const body = await (await f.module.GET(new Request('https://n/api/cron/notifications', { headers: { Authorization: `Bearer ${secret}` } }))).json();
  assert.deepEqual([body.delivery, body.sent, body.uncertain, body.rejected], ['enabled', 1, 1, 1]);
  const finish = Object.fromEntries(f.calls.filter(c => c.name === 'nod_finish_outbox').map(c => [c.args.p_id, c.args.p_status]));
  assert.deepEqual(finish, { 7: 'sent', 8: 'uncertain', 9: 'rejected' });
  const sent = f.calls.find(c => c.smtp).smtp;
  assert.equal(sent.from, 'Nerds of Darts <info@nerdsofdarts.nl>'); assert.equal(sent.replyTo, 'events@nerdsofdarts.nl');
  assert.equal(sent.headers['X-NOD-Event'], 'test-battle'); assert.match(sent.subject, /^\[Nerds of Darts\] /);
  assert.equal(f.calls.find(c => c.transport).transport.secure, true);
  assert.ok(f.calls.includes('smtp-closed'));
  assert.ok(!f.calls.some(c => c.name === 'nod_sweep_outbox'), 'claim performs its own sweep in the database');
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
