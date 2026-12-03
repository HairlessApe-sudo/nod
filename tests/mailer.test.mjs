import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const ENV = { NOD_SMTP_HOST: 'mail.nerdsofdarts.nl', NOD_SMTP_PORT: '465', NOD_SMTP_SECURE: 'true', NOD_SMTP_USER: 'info@nerdsofdarts.nl', NOD_SMTP_PASSWORD: 'synthetic-not-a-real-password' };
function load(transport) {
  const calls = [];
  const nodemailer = { createTransport: options => { calls.push(['create', options]); return transport ?? { sendMail: async () => ({ accepted: ['x'], messageId: '<m@x>' }), close() {} }; } };
  const m = loadTsModule('lib/mailer.ts', { 'server-only': {}, 'node:crypto': crypto, nodemailer: { __esModule: true, default: nodemailer } }, { Buffer }).module;
  return { m, calls };
}
const mail = { kind: 'event_update', to: 'player@example.invalid', subject: 'Programme update', text: 'Hi', html: '<p>Hi</p>', dedupeKey: 'event_update:abc', eventSlug: 'battle-2027' };

test('SMTP is configured only with complete settings and implicit TLS; info@ is the default authenticated sender', () => {
  const { m } = load();
  const c = m.mailConfig(ENV);
  assert.equal(c.host, 'mail.nerdsofdarts.nl'); assert.equal(c.port, 465);
  assert.equal(c.from.tickets, 'Nerds of Darts <info@nerdsofdarts.nl>');
  assert.equal(c.from.events, 'Nerds of Darts <info@nerdsofdarts.nl>');
  assert.deepEqual({ ...c.replyTo }, { tickets: 'tickets@nerdsofdarts.nl', events: 'events@nerdsofdarts.nl', support: 'support@nerdsofdarts.nl' });
  for (const missing of ['NOD_SMTP_HOST', 'NOD_SMTP_USER', 'NOD_SMTP_PASSWORD']) assert.equal(m.mailConfig({ ...ENV, [missing]: '' }), null, missing);
  assert.equal(m.mailConfig({ ...ENV, NOD_SMTP_SECURE: 'false' }), null, 'plain/STARTTLS is refused');
  assert.equal(m.mailConfig({ ...ENV, NOD_MAIL_FROM: 'evil@x.invalid\r\nBcc: a@b.invalid' }), null, 'header injection refused');
  assert.equal(m.mailConfig({ ...ENV, NOD_MAIL_FROM_TICKETS: 'Nerds of Darts Tickets <tickets@nerdsofdarts.nl>' }).from.tickets, 'Nerds of Darts Tickets <tickets@nerdsofdarts.nl>');
  assert.equal(m.emailDeliveryEnabled(ENV), false, 'never on without NOD_EMAIL_DELIVERY=enabled');
  assert.equal(m.emailDeliveryEnabled({ ...ENV, NOD_EMAIL_DELIVERY: 'enabled' }), true);
});

test('messages carry subject prefix, Reply-To by category, NOD headers and a stable Message-ID', () => {
  const { m } = load();
  const c = m.mailConfig(ENV);
  const msg = m.buildMessage({ ...mail, orderNumber: 1042 }, c);
  assert.equal(msg.subject, '[Nerds of Darts] Programme update');
  assert.equal(msg.replyTo, 'events@nerdsofdarts.nl');
  assert.equal(msg.from, 'Nerds of Darts <info@nerdsofdarts.nl>');
  assert.deepEqual({ ...msg.headers }, { 'X-NOD-Message-Type': 'event_update', 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All', 'X-NOD-Event': 'battle-2027', 'X-NOD-Order': '1042' });
  assert.equal(msg.messageId, m.buildMessage(mail, c).messageId, 'same outbox entry, same Message-ID');
  assert.match(msg.messageId, /^<nod-[0-9a-f]{40}@nerdsofdarts\.nl>$/);
  assert.equal(m.buildMessage({ ...mail, kind: 'ticket_invitation' }, c).replyTo, 'tickets@nerdsofdarts.nl');
  assert.doesNotMatch(m.buildMessage({ ...mail, subject: 'a\r\nBcc: x@y' }, c).subject, /[\r\n]/);
  assert.equal(m.buildMessage({ ...mail, eventSlug: 'Bad Slug\r\n' }, c).headers['X-NOD-Event'], undefined);
});

test('SMTP outcomes: only failures before hand-over are retryable; unknown outcomes are never resent', () => {
  const { m } = load();
  const cases = [
    [{ code: 'ECONNECTION', message: 'connect ECONNREFUSED 1.2.3.4:465' }, 'failed'],
    // NOD-20: a refused login or sender is a configuration problem for every message: retry later, never "rejected".
    [{ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535 }, 'failed'],
    [{ code: 'EAUTH', command: 'AUTH PLAIN' }, 'failed'],
    [{ code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550 }, 'failed'],
    [{ code: 'ETIMEDOUT', command: 'CONN', message: 'Connection timeout' }, 'failed'],
    [{ code: 'ETIMEDOUT', command: 'CONN', message: 'Greeting never received' }, 'failed'],
    // nodemailer labels a connection lost AFTER the message content was sent as command "CONN" (observed on the wire).
    [{ code: 'ECONNECTION', command: 'CONN', message: 'Connection closed unexpectedly' }, 'uncertain'],
    [{ code: 'ETIMEDOUT', command: 'CONN', message: 'Timeout' }, 'uncertain'],
    [{ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }, 'rejected'],
    [{ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 451 }, 'failed'],
    [{ code: 'EMESSAGE', command: 'DATA', responseCode: 554 }, 'rejected'],
    [{ code: 'ETIMEDOUT', command: 'DATA' }, 'uncertain'],
    [{ code: 'ECONNECTION', command: 'DATA', message: 'Connection closed unexpectedly' }, 'uncertain'],
    [{ code: 'ESOCKET' }, 'uncertain'],
    [new Error('weird'), 'uncertain'],
  ];
  for (const [error, status] of cases) assert.equal(m.classifySmtpError(error).status, status, JSON.stringify(error));
});

test('the transport always uses implicit TLS with certificate checks and bounded timeouts', async () => {
  const sent = [];
  const { m, calls } = load({ sendMail: async msg => { sent.push(msg); return { accepted: [msg.to], messageId: msg.messageId }; }, close() { sent.push('closed'); } });
  const mailer = m.createMailer(m.mailConfig(ENV));
  const opts = calls[0][1];
  assert.equal(opts.secure, true); assert.equal(opts.port, 465); assert.equal(opts.tls.rejectUnauthorized, true); assert.equal(opts.tls.minVersion, 'TLSv1.2');
  assert.ok(opts.connectionTimeout <= 10000 && opts.socketTimeout <= 20000);
  const r = await mailer.send(mail);
  assert.equal(r.status, 'sent'); assert.match(r.messageId, /^<nod-/);
  mailer.close(); assert.equal(sent.at(-1), 'closed');
  const failing = load({ sendMail: async () => { throw Object.assign(new Error('x'), { code: 'ETIMEDOUT', command: 'DATA' }); }, close() {} }).m;
  assert.equal((await failing.createMailer(failing.mailConfig(ENV)).send(mail)).status, 'uncertain');
});
