import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const contract = () => loadTsModule('lib/ops-contract.ts').module;
const money = () => loadTsModule('lib/money.ts', {}, { Intl }).module;
const time = () => loadTsModule('lib/time.ts', {}, { Intl }).module;
const J = v => JSON.parse(JSON.stringify(v));
const ID = '12345678-1234-1234-1234-123456789abc';

test('provider decimal amounts parse exactly to integer cents and reject float-like or malformed input', () => {
  const { decimalStringToCents: p, centsToDecimalString: f } = money();
  assert.equal(p('12.50'), 1250); assert.equal(p('0.01'), 1); assert.equal(p('19.99'), 1999); assert.equal(p('1000000.10'), 100000010);
  for (const bad of ['12.5', '12', '1e3', '-1.00', ' 1.00', '01.00', '1.005', 12.5, null, '', 'NaN', '99999999999.00']) assert.equal(p(bad), null, String(bad));
  assert.equal(f(1250), '12.50'); assert.equal(f(1), '0.01'); assert.throws(() => f(1.5)); assert.throws(() => f(-1));
  for (let c = 0; c < 5000; c += 7) assert.equal(p(f(c)), c);
});

test('Amsterdam wall-clock conversion handles winter, summer and invalid dates', () => {
  const { amsterdamLocalToIso: toIso, isoToAmsterdamLocal: toLocal } = time();
  assert.equal(toIso('2026-12-05T14:00'), '2026-12-05T14:00:00+01:00');
  assert.equal(toIso('2027-07-01T09:30'), '2027-07-01T09:30:00+02:00');
  assert.equal(toIso('2027-02-30T10:00'), null); assert.equal(toIso('2027-07-01 09:30'), null);
  assert.equal(toLocal('2026-12-05T13:00:00Z'), '2026-12-05T14:00');
  assert.equal(toLocal('2027-07-01T07:30:00Z'), '2027-07-01T09:30');
  assert.equal(toLocal(toIso('2027-03-28T01:30')), '2027-03-28T01:30');
});

test('check-in references accept ticket numbers and QR payloads only', () => {
  const { parseCheckinReference: p, ticketQrPayload: qr } = contract();
  assert.equal(p(' 1042 '), '1042'); assert.equal(p(`NOD1:${ID.toUpperCase()}`), `NOD1:${ID}`); assert.equal(p(ID), `NOD1:${ID}`);
  for (const bad of ['', 'abc', '1'.repeat(13), `NOD2:${ID}`, `${ID}; drop`, null, 12]) assert.equal(p(bad), null, String(bad));
  assert.equal(qr(ID), `NOD1:${ID}`); assert.equal(qr('not-a-token'), null);
});

test('schedule entries require exact keys, real instants, ordered times and unique team ids', () => {
  const { parseScheduleEntry: p } = contract();
  const ok = { title: 'Round 1', startsAt: '2030-06-01T10:00:00+02:00', endsAt: '2030-06-01T11:00:00+02:00', published: false, teamIds: [ID] };
  assert.ok(p(ok)); assert.equal(p(ok).gameId, null);
  for (const bad of [{ ...ok, extra: 1 }, { ...ok, title: ' ' }, { ...ok, endsAt: ok.startsAt }, { ...ok, startsAt: '2030-02-30T10:00:00Z' },
    { ...ok, startsAt: '2030-06-01T10:00:00' }, { ...ok, teamIds: [ID, ID] }, { ...ok, teamIds: ['x'] }, { ...ok, published: 'true' },
    { ...ok, endsAt: '2030-06-02T12:00:00+02:00' }, { ...ok, notes: 'a'.repeat(2001) }, { ...ok, title: 'bad\u0007' }, [], null])
    assert.equal(p(bad), null, JSON.stringify(bad));
});

test('participant self-service fields are bounded and only allow-listed keys pass', () => {
  const { parseParticipantFields: p } = contract();
  const ok = { firstName: 'Test', lastName: 'Player', dietaryConfirmed: true, phone: '+31 6 1234 5678', dietaryRequirements: null };
  assert.deepEqual(J(p(ok)), { firstName: 'Test', lastName: 'Player', phone: '+31 6 1234 5678', dietaryRequirements: null, dietaryConfirmed: true });
  for (const bad of [{ ...ok, email: 'x@example.invalid' }, { ...ok, ticketId: ID }, { ...ok, phone: 'call me' }, { ...ok, firstName: '' }, { ...ok, dietaryConfirmed: 1 }, { ...ok, holder_id: ID }])
    assert.equal(p(bad), null, JSON.stringify(bad));
});

test('waitlist, team, distribution and settings inputs reject coercion and extra keys', () => {
  const c = contract();
  assert.deepEqual(J(c.parseWaitlistJoin({ eventId: ID, email: ' Fan@Example.invalid ', name: 'Fan' })), { eventId: ID, ticketTypeId: null, email: 'fan@example.invalid', name: 'Fan' });
  assert.equal(c.parseWaitlistJoin({ eventId: ID, email: 'nope', name: 'Fan' }), null);
  assert.equal(c.parseWaitlistJoin({ eventId: ID, email: 'a@b.cd', name: 'Fan', admin: true }), null);
  assert.ok(c.parseTeam({ name: 'Red team', colourId: ID })); assert.equal(c.parseTeam({ name: 'x'.repeat(61), colourId: null }), null);
  assert.equal(c.parseDistribution({ apply: true }), null); assert.deepEqual(J(c.parseDistribution({ apply: true, expectedUnassigned: 3 })), { apply: true, expectedUnassigned: 3 });
  assert.equal(c.parseSettings({ requireClaim: true, requirePhone: false }), null);
  assert.equal(c.parseSettings({ requireClaim: 'yes', requirePhone: false, requireDietaryConfirmation: false }), null);
  assert.equal(c.parseReason('ok'), null); assert.equal(c.parseReason('Wrong person'), 'Wrong person');
  assert.equal(c.parsePage('0'), null); assert.equal(c.parsePage('10001'), null); assert.equal(c.parsePage(null), 1);
});

test('objects with injected prototypes or class instances are rejected', () => {
  const { parseTeam: p } = contract();
  assert.equal(p(Object.assign(Object.create({ injected: true }), { name: 'A', colourId: null })), null);
  assert.equal(p(new (class { constructor() { this.name = 'A'; this.colourId = null; } })()), null);
  assert.ok(p(Object.assign(Object.create(null), { name: 'A', colourId: null })));
});

test('NOD-20: organiser euro input converts exactly to integer cents and rejects ambiguous amounts', () => {
  const { euroInputToCents: c } = money();
  for (const [input, cents] of [['15', 1500], ['15.5', 1550], ['12,50', 1250], ['0', 0], [' 27.50 ', 2750], ['0.01', 1], ['21474836.47', 2147483647]]) assert.equal(c(input), cents, input);
  for (const bad of ['', '-1', '1.234,50', '12.505', '1e3', '01', 'ten', '€15', '21474836.48', null, 15]) assert.equal(c(bad), null, String(bad));
});

test('NOD-20: dates are shown in English, Amsterdam time, consistently with the rest of the site', () => {
  const { formatDateTime, formatDay, formatTime } = time();
  assert.equal(formatDateTime('2026-12-24T18:00:00Z'), 'Thu, 24 Dec 2026, 19:00');
  assert.equal(formatDay('2026-07-01T10:00:00Z'), 'Wednesday 1 July');
  assert.equal(formatTime('2026-07-01T10:00:00Z'), '12:00');
});
