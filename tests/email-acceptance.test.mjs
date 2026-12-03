// NOD-20 email acceptance against a local SMTP catcher (no real mail is ever sent).
// The production mailer (lib/mailer.ts) talks real SMTP over implicit TLS with certificate
// verification to a throwaway in-process server on 127.0.0.1. The server's self-signed
// certificate is generated per run with openssl and trusted only for this test connection.
// If openssl is not available the wire tests are skipped (reported as skipped, never passed).
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import nodemailer from 'nodemailer';
import { loadTsModule } from './helpers/load-ts-module.mjs';

function certificate() {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-smtp-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
    const pair = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
    fs.rmSync(dir, { recursive: true, force: true });
    return pair;
  } catch { return null; }
}
const pair = certificate();
const skip = pair ? false : 'openssl unavailable: SMTP wire tests not executed';

// Minimal SMTP catcher. mode: 'accept' | 'reject-rcpt' (550) | 'busy' (421 at MAIL FROM) | 'drop-after-data' | 'bad-auth' (535)
function catcher(mode = 'accept') {
  const messages = []; const sessions = [];
  const server = tls.createServer({ key: pair.key, cert: pair.cert, minVersion: 'TLSv1.2' }, socket => {
    const s = { auth: null, from: null, rcpt: [], data: null }; sessions.push(s);
    let buffer = ''; let inData = false;
    const say = line => socket.write(`${line}\r\n`);
    say('220 localhost NOD test catcher');
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n'); if (end < 0) return;
          s.data = buffer.slice(0, end); buffer = buffer.slice(end + 5); inData = false;
          if (mode === 'drop-after-data') { socket.destroy(); return; }
          messages.push({ ...s }); say('250 2.0.0 queued as TEST');
          continue;
        }
        const nl = buffer.indexOf('\r\n'); if (nl < 0) return;
        const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 2);
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') { socket.write('250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n'); }
        else if (verb === 'AUTH') { s.auth = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString('utf8').split('\u0000')[1] ?? null; say(mode === 'bad-auth' ? '535 5.7.8 authentication failed' : '235 2.7.0 ok'); }
        else if (verb === 'MAIL') { if (mode === 'busy') say('421 4.3.2 try again later'); else { s.from = line; say('250 ok'); } }
        else if (verb === 'RCPT') { if (mode === 'reject-rcpt') say('550 5.1.1 no such user'); else { s.rcpt.push(line); say('250 ok'); } }
        else if (verb === 'DATA') { inData = true; say('354 go ahead'); }
        else if (verb === 'QUIT') { say('221 bye'); socket.end(); }
        else if (verb === 'RSET' || verb === 'NOOP') say('250 ok');
        else say('502 not implemented');
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, messages, sessions, close: () => new Promise(r => server.close(r)) })));
}

const load = () => loadTsModule('lib/mailer.ts', { 'server-only': {}, 'node:crypto': crypto, nodemailer: { __esModule: true, default: nodemailer } }, { Buffer }).module;
const templates = () => loadTsModule('lib/email-templates.ts', {}, { Intl }).module;
const envFor = port => ({ NOD_SMTP_HOST: 'localhost', NOD_SMTP_PORT: String(port), NOD_SMTP_SECURE: 'true', NOD_SMTP_USER: 'info@nerdsofdarts.nl', NOD_SMTP_PASSWORD: 'synthetic-test-only' });
// Same transport options as production; only the test CA is added so certificate checks stay on.
const trusting = options => { assert.equal(options.secure, true); assert.equal(options.tls.rejectUnauthorized, true); return nodemailer.createTransport({ ...options, tls: { ...options.tls, ca: pair.cert } }); };
// Unfolded header value with RFC 2047 encoded words decoded (nodemailer encodes non-ASCII subjects).
const decodeWords = v => v.replace(/=\?UTF-8\?([QB])\?([^?]*)\?=\s*/gi, (_, enc, text) => enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64').toString('utf8')
  : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'));
const header = (raw, name) => decodeWords((new RegExp(`^${name}: (.*(?:\\r\\n[ \\t].*)*)`, 'mi').exec(raw)?.[1] ?? '').replace(/\r\n[ \t]+/g, ' ')).trim();

test('every transactional email is delivered over implicit TLS with the right sender, Reply-To, subject and NOD headers', { skip }, async () => {
  const smtp = await catcher();
  const m = load(); const t = templates();
  const config = m.mailConfig(envFor(smtp.port)); const mailer = m.createMailer(config, trusting);
  const payload = { eventName: 'NOD Winter Night', eventSlug: 'nod-winter-night', startsAt: '2027-01-23T18:00:00Z', message: 'Doors open 30 minutes earlier.' };
  const cases = [
    { kind: 'ticket_invitation', subject: 'Your tickets — order #5001', text: 'Claim your ticket: http://localhost/claim-ticket?token=x', html: '<p>Claim</p>', category: 'tickets', order: 5001 },
    ...['registration_reminder', 'event_update', 'event_cancelled'].map(kind => ({ kind, ...t.renderEmail({ kind, payload, ticketLink: kind === 'registration_reminder' ? 'http://localhost/ticket#t=' + 'a'.repeat(64) : null }, 'http://localhost'), category: kind === 'registration_reminder' ? 'tickets' : 'events' })),
  ];
  for (const c of cases) {
    const result = await mailer.send({ kind: c.kind, to: 'player@example.invalid', subject: c.subject, text: c.text, html: c.html, dedupeKey: `${c.kind}:test`, eventSlug: c.order ? null : 'nod-winter-night', orderNumber: c.order ?? null });
    assert.equal(result.status, 'sent', c.kind);
  }
  mailer.close(); await smtp.close();
  assert.equal(smtp.messages.length, 4);
  for (const [i, c] of cases.entries()) {
    const msg = smtp.messages[i]; const raw = msg.data;
    assert.equal(msg.auth, 'info@nerdsofdarts.nl', 'authenticates as info@');
    assert.match(msg.from, /MAIL FROM:<info@nerdsofdarts\.nl>/i, 'envelope sender is the authenticated mailbox');
    assert.match(header(raw, 'From'), /info@nerdsofdarts\.nl/);
    assert.equal(header(raw, 'Reply-To'), `${c.category}@nerdsofdarts.nl`, c.kind);
    assert.ok(header(raw, 'Subject').length > 0);
    assert.equal(header(raw, 'X-NOD-Message-Type'), c.kind);
    assert.equal(header(raw, 'Auto-Submitted'), 'auto-generated');
    assert.match(header(raw, 'Message-ID'), /^<nod-[0-9a-f]{40}@nerdsofdarts\.nl>$/);
    if (c.order) assert.equal(header(raw, 'X-NOD-Order'), '5001'); else assert.equal(header(raw, 'X-NOD-Event'), 'nod-winter-night');
    assert.doesNotMatch(raw, /synthetic-test-only/, 'credentials never appear in a message');
  }
  // Subjects carry the configured prefix and never personal details.
  assert.equal(header(smtp.messages[0].data, 'Subject'), '[Nerds of Darts] Your tickets — order #5001');
  assert.equal(header(smtp.messages[1].data, 'Subject'), '[Nerds of Darts] Almost game time — complete your NOD registration');
  assert.match(header(smtp.messages[3].data, 'Subject'), /^\[Nerds of Darts\] Update about a Nerds of Darts event/);
});

test('a configured alias sender is used only when explicitly set', { skip }, async () => {
  const smtp = await catcher(); const m = load();
  const mailer = m.createMailer(m.mailConfig({ ...envFor(smtp.port), NOD_MAIL_FROM_EVENTS: 'Nerds of Darts Events <events@nerdsofdarts.nl>' }), trusting);
  assert.equal((await mailer.send({ kind: 'event_update', to: 'p@example.invalid', subject: 'x', text: 'x', html: 'x', dedupeKey: 'k1' })).status, 'sent');
  assert.equal((await mailer.send({ kind: 'registration_reminder', to: 'p@example.invalid', subject: 'x', text: 'x', html: 'x', dedupeKey: 'k2' })).status, 'sent');
  mailer.close(); await smtp.close();
  assert.match(header(smtp.messages[0].data, 'From'), /events@nerdsofdarts\.nl/);
  assert.match(header(smtp.messages[1].data, 'From'), /info@nerdsofdarts\.nl/);
});

for (const [mode, expected] of [['reject-rcpt', 'rejected'], ['busy', 'failed'], ['bad-auth', 'failed'], ['drop-after-data', 'uncertain']]) {
  test(`SMTP ${mode} is classified as ${expected}`, { skip }, async () => {
    const smtp = await catcher(mode); const m = load();
    const mailer = m.createMailer(m.mailConfig(envFor(smtp.port)), trusting);
    const result = await mailer.send({ kind: 'event_update', to: 'p@example.invalid', subject: 'x', text: 'x', html: 'x', dedupeKey: `k-${mode}` });
    mailer.close(); await smtp.close();
    assert.equal(result.status, expected, JSON.stringify(result));
    assert.equal(smtp.messages.length, 0, 'nothing was recorded as delivered');
    assert.doesNotMatch(JSON.stringify(result), /synthetic-test-only/);
  });
}

test('connection refused before hand-over is a retryable failure; an untrusted certificate is never accepted', { skip }, async () => {
  const m = load();
  const free = await new Promise(r => { const s = tls.createServer({ key: pair.key, cert: pair.cert }); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const refused = await m.createMailer(m.mailConfig(envFor(free)), trusting).send({ kind: 'event_update', to: 'p@example.invalid', subject: 'x', text: 'x', html: 'x', dedupeKey: 'k-refused' });
  assert.equal(refused.status, 'failed');
  const smtp = await catcher();
  const untrusted = await m.createMailer(m.mailConfig(envFor(smtp.port))).send({ kind: 'event_update', to: 'p@example.invalid', subject: 'x', text: 'x', html: 'x', dedupeKey: 'k-untrusted' });
  await smtp.close();
  assert.notEqual(untrusted.status, 'sent', 'self-signed certificate without explicit trust is refused');
  assert.equal(smtp.messages.length, 0);
  assert.equal(smtp.sessions.every(s => s.auth === null), true, 'password is never sent over an unverified connection');
});

test('delivery stays off unless explicitly enabled, even with complete SMTP settings', () => {
  const m = load(); const env = envFor(465);
  assert.equal(m.emailDeliveryEnabled(env), false);
  assert.equal(m.emailDeliveryEnabled({ ...env, NOD_EMAIL_DELIVERY: 'true' }), false);
  assert.equal(m.emailDeliveryEnabled({ ...env, NOD_EMAIL_DELIVERY: 'enabled' }), true);
  assert.equal(m.emailDeliveryEnabled({ NOD_EMAIL_DELIVERY: 'enabled' }), false);
});
