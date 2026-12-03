// End-to-end synthetic acceptance scenario (programme §12) against REAL PostgreSQL 17, through the
// same service-role RPCs the Next.js routes call. Fictional data only. Scenario F (financial
// consistency) is covered in depth by checkout-payment.db.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createScratchDatabase, skipReason, asRole } from '../helpers/local-db.mjs';
import { draft, claimsFor, seedActor, serviceCall, holder } from '../helpers/db-fixtures.mjs';

const skip = skipReason();
let db; const s = {};
const rpc = async (fn, ...args) => (await serviceCall(db.pool, `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) AS r`, args)).rows[0].r;
const day = (d, h) => { const t = new Date(Date.now() + d * 864e5); t.setUTCHours(h, 0, 0, 0); return t.toISOString(); };

test.before(async () => { if (!skip) { db = await createScratchDatabase(); s.admin = await seedActor(db.pool, 'owner'); s.staff = await seedActor(db.pool, 'editor'); } });
test.after(async () => { await db?.drop(); });

test('Scenario A — administrator prepares and publishes an event', { skip }, async () => {
  const loc = await rpc('nod_admin_save_location', s.admin, null, null, { name: 'Synthetic Arena', address: 'Teststraat 1, Testdorp', city: 'Testdorp', postal_code: null, country: 'NL', description: null, map_url: null, active: true });
  s.location = loc.location.id;
  const input = { name: 'Synthetic Summer Battle', slug: 'synthetic-summer-battle', short_description: 'A fictional acceptance event', description: 'Fictional event used for local acceptance testing.',
    starts_at: day(40, 8), ends_at: day(40, 16), capacity: 8, status: 'draft', catering_included: true, featured_image_url: null, location_id: s.location,
    event_type: 'outdoor', registration_opens_at: null, registration_closes_at: null, organizer_notes: 'Private synthetic note' };
  const created = await rpc('nod_admin_save_event', s.admin, null, null, input, false);
  s.event = created.event.id; s.input = input;
  const tt = { description: null, sales_start: null, sales_end: null, active: true, catering_included: true };
  s.player = (await rpc('nod_admin_save_ticket_type', s.admin, s.event, null, null, { ...tt, name: 'Player', price_cents: 3750, quantity_available: 6 })).ticketType.id;
  s.spectator = (await rpc('nod_admin_save_ticket_type', s.admin, s.event, null, null, { ...tt, name: 'Spectator', price_cents: 1000, quantity_available: 2 })).ticketType.id;
  const { colours } = await rpc('nod_ops_teams', s.admin, s.event);
  s.teams = [];
  for (const c of colours.filter(x => ['Red', 'Yellow', 'Blue', 'Green'].includes(x.name))) s.teams.push((await rpc('nod_ops_save_team', s.admin, s.event, null, `Team ${c.name}`, c.id)).teamId);
  assert.equal(s.teams.length, 4);
  const game = (await rpc('nod_ops_save_game', s.admin, null, { name: 'Synthetic Capture the Flag', shortDescription: 'Fictional', durationMinutes: 45 })).gameId;
  await rpc('nod_ops_link_game', s.admin, s.event, game, true);
  for (const [title, h, teams, published] of [['Arrival & registration', 8, [], true], ['Safety briefing', 9, [], true], ['Round 1', 10, s.teams.slice(0, 2), false]])
    await rpc('nod_ops_save_schedule_entry', s.admin, s.event, null, { title, startsAt: day(40, h), endsAt: day(40, h + 1), teamIds: teams, published, gameId: title === 'Round 1' ? game : null, location: 'Field A', description: null, notes: null });
  const { rows: [{ version }] } = await db.pool.query('SELECT version FROM public.events WHERE id=$1', [s.event]);
  await rpc('nod_admin_save_event', s.admin, s.event, version, { ...input, status: 'published' }, true);
  const pub = await asRole(db.pool, 'anon', null, c => c.query('SELECT name FROM public.events WHERE id=$1', [s.event]));
  assert.equal(pub.rows.length, 1, 'published event is publicly visible');
  const notes = await asRole(db.pool, 'anon', null, c => c.query('SELECT * FROM public.events WHERE id=$1', [s.event]));
  assert.equal(JSON.stringify(notes.rows).includes('Private synthetic note'), false, 'organizer notes are not public');
});

test('Scenario B — guest buys several tickets with a server-calculated total and receives tickets', { skip }, async () => {
  const items = [{ ticketTypeId: s.player, quantity: 3 }, { ticketTypeId: s.spectator, quantity: 1 }];
  const d = await draft(db.pool, s.event, items, { holders: [holder(1, true), holder(2), holder(3), holder(4)] });
  assert.equal(d.totalCents, 3 * 3750 + 1000);
  const claims = await claimsFor(db.pool, d.orderId);
  s.claimHash = claims[1].tokenHash;
  const rows = (await serviceCall(db.pool, `SELECT * FROM public.fulfill_paid_order($1,'development','tr_synthetic_acceptance','test',$2,0,0,'{}'::jsonb,now(),$3::jsonb)`, [d.orderId, d.totalCents, JSON.stringify(claims)])).rows;
  assert.equal(rows.length, 4); s.order = d.orderId;
  s.tickets = (await db.pool.query('SELECT id, ticket_number, qr_token, claim_token_hash FROM public.tickets WHERE order_id=$1 ORDER BY ticket_number', [d.orderId])).rows;
  const avail = await asRole(db.pool, 'anon', null, c => c.query('SELECT public.nod_public_availability($1) AS a', [s.event]));
  assert.equal(avail.rows[0].a.soldOut, false);
  assert.ok(avail.rows[0].a.ticketTypes.some(t => t.id === s.spectator && t.soldOut === false));
});

test('Scenario C — participant claims a ticket and completes registration', { skip }, async () => {
  s.participant = await seedActor(db.pool, null);
  const target = s.tickets.find(t => t.claim_token_hash === s.claimHash);
  const claimed = await serviceCall(db.pool, 'SELECT * FROM public.claim_ticket_for_user($1,$2)', [s.participant, s.claimHash]);
  assert.equal(claimed.rows.length, 1);
  await assert.rejects(serviceCall(db.pool, 'SELECT * FROM public.claim_ticket_for_user($1,$2)', [await seedActor(db.pool, null), s.claimHash]), 'token cannot be reused by another account');
  const mine = await rpc('nod_participant_tickets', s.participant);
  assert.equal(mine.tickets.length, 1); assert.equal(mine.tickets[0].ticketId, target.id);
  await rpc('nod_participant_update', s.participant, target.id, { firstName: 'Fictional', lastName: 'Participant', phone: '+31 6 0000 0001', dietaryRequirements: 'Gluten-free (synthetic)', dietaryConfirmed: true });
  const after = (await rpc('nod_participant_tickets', s.participant)).tickets[0];
  assert.equal(after.registrationComplete, true);
  assert.deepEqual(after.schedule.map(x => x.title), ['Arrival & registration', 'Safety briefing'], 'draft schedule entries are not shown');
  s.claimedTicket = target;
});

test('Scenario D — operations: orders, registrations, teams, schedule publication, check-in', { skip }, async () => {
  const orders = await rpc('nod_ops_orders', s.admin, s.event, 1, 'paid', null);
  assert.equal(orders.orders.length, 1); assert.deepEqual(orders.orders[0].warnings, []);
  const parts = await rpc('nod_ops_participants', s.staff, s.event, 1, 'all', null);
  assert.equal(parts.summary.total, 4);
  const preview = await rpc('nod_ops_distribute_teams', s.staff, s.event, false, null);
  await rpc('nod_ops_distribute_teams', s.staff, s.event, true, preview.unassigned);
  assert.equal((await rpc('nod_ops_teams', s.staff, s.event)).unassigned, 0);
  const sched = await rpc('nod_ops_schedule', s.staff, s.event);
  const draftEntry = sched.entries.find(e => !e.published);
  await rpc('nod_ops_save_schedule_entry', s.staff, s.event, draftEntry.id, { title: draftEntry.title, startsAt: draftEntry.startsAt, endsAt: draftEntry.endsAt, teamIds: draftEntry.teamIds, published: true, gameId: draftEntry.gameId, location: draftEntry.location, description: null, notes: null });
  const pub = await asRole(db.pool, 'anon', null, c => c.query('SELECT title FROM public.event_schedule WHERE event_id=$1', [s.event]));
  assert.equal(pub.rows.length, 3);
  const first = await rpc('nod_ops_checkin', s.staff, s.event, `NOD1:${s.claimedTicket.qr_token}`);
  const second = await rpc('nod_ops_checkin', s.staff, s.event, String(s.claimedTicket.ticket_number));
  assert.equal(first.result, 'checked_in'); assert.equal(second.result, 'already_checked_in');
  assert.equal(first.ticket.name, 'Fictional Participant');
});

test('Scenario E — unauthorised actions are rejected', { skip }, async () => {
  const visitor = await seedActor(db.pool, null);
  await assert.rejects(rpc('nod_admin_dashboard', visitor), e => e.code === 'NOD80', 'administration');
  await assert.rejects(rpc('nod_admin_save_event', visitor, s.event, 1, { ...s.input, name: 'Hijacked' }, false), e => e.code === 'NOD80', 'modify event');
  for (const role of ['anon', 'authenticated']) {
    // NOD-19 hardening: browser roles have no table privilege at all on orders / order holders.
    await assert.rejects(asRole(db.pool, role, visitor, c => c.query('SELECT * FROM public.orders WHERE id=$1', [s.order])), e => e.code === '42501', `${role} cannot read another order`);
    await assert.rejects(asRole(db.pool, role, visitor, c => c.query('SELECT * FROM public.order_holders')), e => e.code === '42501', `${role} cannot read participant data`);
    const t = role === 'anon' ? { rows: [] } : await asRole(db.pool, role, visitor, c => c.query('SELECT * FROM public.tickets'));
    if (role === 'anon') await assert.rejects(asRole(db.pool, role, null, c => c.query('SELECT * FROM public.tickets')), e => e.code === '42501');
    assert.equal(t.rows.length, 0, `${role} cannot read other tickets`);
    await assert.rejects(asRole(db.pool, role, visitor, c => c.query(`SELECT * FROM public.fulfill_paid_order($1,'development','x','x',1,0,0,'{}'::jsonb,now(),'[]'::jsonb)`, [s.order])), e => e.code === '42501', 'confirm unpaid order');
    await assert.rejects(asRole(db.pool, role, visitor, c => c.query(`UPDATE public.ticket_types SET price_cents = 1 WHERE id=$1`, [s.player])), e => e.code === '42501', 'manipulate price');
  }
  await assert.rejects(serviceCall(db.pool, 'SELECT * FROM public.claim_ticket_for_user($1,$2)', [visitor, crypto.randomBytes(32).toString('hex')]), 'claim with a guessed token');
  const priced = { eventId: s.event, customerEmail: 'x@example.invalid', customerPhone: '', items: [{ ticketTypeId: s.player, quantity: 1, priceCents: 1 }], holders: [holder(9, true)] };
  await assert.rejects(serviceCall(db.pool, 'SELECT public.create_checkout_draft($1,$2,$3,$4::jsonb,900)', ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), JSON.stringify(priced)]), e => e.code === 'NOD90', 'client-supplied price is refused');
  await assert.rejects(draft(db.pool, s.event, [{ ticketTypeId: s.spectator, quantity: 2 }]), e => e.code === 'NOD91', 'cannot exceed ticket-type capacity');
  await assert.rejects(rpc('nod_participant_update', visitor, s.claimedTicket.id, { firstName: 'X', lastName: 'Y', dietaryConfirmed: false }), e => e.code === 'NOD83', 'cannot edit another participant');
  await assert.rejects(rpc('nod_ops_dietary', visitor, s.event), e => e.code === 'NOD80', 'non-organisers cannot read dietary data');
});

test('Scenario F (summary) — inventory, orders and tickets remain consistent', { skip }, async () => {
  await draft(db.pool, s.event, [{ ticketTypeId: s.spectator, quantity: 1 }]);
  const inv = await rpc('nod_ops_inventory', s.admin, s.event);
  assert.deepEqual([inv.totals.confirmed, inv.totals.pending, inv.totals.issuedTickets, inv.totals.available], [4, 1, 4, 3]);
  const avail = await asRole(db.pool, 'anon', null, c => c.query('SELECT public.nod_public_availability($1) AS a', [s.event]));
  assert.equal(avail.rows[0].a.ticketTypes.find(t => t.id === s.spectator).soldOut, true, 'spectator sold out incl. active hold');
  const { rows: [{ n }] } = await db.pool.query('SELECT count(*)::int n FROM public.tickets WHERE event_id=$1', [s.event]);
  assert.equal(n, 4);
});
