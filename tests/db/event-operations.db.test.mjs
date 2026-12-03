// REAL PostgreSQL 17 tests for 20261203090000_event_operations.sql (plus A11 admin RPC checks).
// Skipped unless NOD_ALLOW_LOCAL_DB_TESTS=1 and a loopback NOD_LOCAL_DB_URL are provided.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScratchDatabase, skipReason, asRole } from '../helpers/local-db.mjs';
import { seedEvent, draft, pay, seedActor, serviceCall, uuid } from '../helpers/db-fixtures.mjs';

const skip = skipReason();
let db, admin, editor, finance, outsider, eventId, ticketTypeId, tickets;
const rpc = async (fn, ...args) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(',');
  const { rows: [r] } = await serviceCall(db.pool, `SELECT public.${fn}(${ph}) AS r`, args);
  return r.r;
};
const code = c => e => e.code === c;

test.before(async () => {
  if (skip) return;
  db = await createScratchDatabase();
  [admin, editor, finance] = [await seedActor(db.pool, 'admin'), await seedActor(db.pool, 'editor'), await seedActor(db.pool, 'finance')];
  outsider = await seedActor(db.pool, null);
  ({ eventId, ticketTypes: [ticketTypeId] } = await seedEvent(db.pool, { capacity: 20, types: [{ name: 'Player', price: 3500, qty: 12 }] }));
  const d = await draft(db.pool, eventId, [{ ticketTypeId, quantity: 6 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  tickets = (await db.pool.query('SELECT id, ticket_number, qr_token FROM public.tickets WHERE event_id=$1 ORDER BY ticket_number', [eventId])).rows;
  await db.pool.query(`UPDATE public.tickets SET dietary_requirements = 'Vegetarian (synthetic)' WHERE id = $1`, [tickets[0].id]);
});
test.after(async () => { await db?.drop(); });

test('capabilities map onto existing roles; no role and inactive profiles are refused', { skip }, async () => {
  const caps = async a => (await rpc('nod_ops_capabilities', a)).capabilities.sort();
  assert.ok((await caps(admin)).includes('dietary.read'));
  // NOD-19: every assigned role is a trusted organiser with the same application rights.
  assert.deepEqual(await caps(editor), await caps(admin));
  assert.deepEqual(await caps(finance), await caps(admin));
  await assert.rejects(rpc('nod_ops_capabilities', outsider), code('NOD80'));
  await assert.rejects(rpc('nod_ops_orders', outsider, null, 1, 'all', null), code('NOD80'));
  await assert.rejects(rpc('nod_ops_dietary', outsider, eventId), code('NOD80'));
  await assert.rejects(rpc('nod_ops_checkin', outsider, eventId, '1'), code('NOD80'));
  const inactive = await seedActor(db.pool, 'admin');
  await db.pool.query('UPDATE public.profiles SET active=false WHERE id=$1', [inactive]);
  await assert.rejects(rpc('nod_ops_inventory', inactive, eventId), code('NOD80'));
});

test('browser roles cannot execute operations functions or read private tables', { skip }, async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const sql of [`SELECT public.nod_ops_inventory('${admin}','${eventId}')`, `SELECT public.nod_ops_checkin('${admin}','${eventId}','1')`,
      `SELECT public.nod_participant_tickets('${admin}')`, `SELECT public.nod_waitlist_join('${eventId}',NULL,'a@example.invalid','A')`,
      'SELECT * FROM nod_ops_private.audit_log', 'SELECT * FROM nod_ops_private.waitlist']) {
      await assert.rejects(asRole(db.pool, role, admin, c => c.query(sql)), code('42501'), `${role}: ${sql}`);
    }
    await assert.rejects(asRole(db.pool, role, admin, c => c.query(`UPDATE public.tickets SET status='checked_in'`)), code('42501'));
  }
});

test('inventory overview reflects confirmed, pending and expired holds from real orders', { skip }, async () => {
  const pending = await draft(db.pool, eventId, [{ ticketTypeId, quantity: 2 }]);
  const expired = await draft(db.pool, eventId, [{ ticketTypeId, quantity: 1 }]);
  await db.pool.query(`UPDATE public.orders SET expires_at = now() - interval '1 minute' WHERE id=$1`, [expired.orderId]);
  const inv = await rpc('nod_ops_inventory', finance, eventId);
  assert.deepEqual([inv.totals.confirmed, inv.totals.pending, inv.totals.expiredHolds, inv.totals.issuedTickets], [6, 2, 1, 6]);
  assert.equal(inv.totals.available, 20 - 6 - 2);
  assert.equal(inv.ticketTypes[0].available, 12 - 6 - 2);
  await serviceCall(db.pool, 'SELECT public.cancel_checkout_draft($1)', [pending.orderId]);
  assert.equal((await rpc('nod_ops_inventory', admin, eventId)).totals.pending, 0);
});

test('order overview: filters, search, historical prices and reconciliation warnings', { skip }, async () => {
  const list = await rpc('nod_ops_orders', finance, eventId, 1, 'paid', null);
  assert.equal(list.orders.length, 1);
  const paid = list.orders[0];
  assert.equal(paid.quantity, 6); assert.equal(paid.ticketsIssued, 6); assert.deepEqual(paid.warnings, []);
  assert.equal((await rpc('nod_ops_orders', finance, null, 1, 'all', String(paid.orderNumber))).orders.length, 1);
  await db.pool.query('UPDATE public.ticket_types SET price_cents = 9999 WHERE id=$1', [ticketTypeId]);
  const detail = await rpc('nod_ops_order', finance, paid.id);
  assert.equal(detail.items[0].unitPriceCents, 3500, 'historical price preserved after price change');
  assert.ok(detail.payments[0].reference.startsWith('…'));
  assert.equal(JSON.stringify(detail).includes('tr_synthetic'), false, 'provider id is masked');
  await db.pool.query('UPDATE public.ticket_types SET price_cents = 3500 WHERE id=$1', [ticketTypeId]);
});

test('participant overview excludes contact and dietary data; dietary view is restricted and audited', { skip }, async () => {
  const p = await rpc('nod_ops_participants', editor, eventId, 1, 'all', null);
  assert.equal(p.participants.length, 6); assert.equal(p.summary.total, 6);
  const text = JSON.stringify(p);
  assert.equal(text.includes('@example.invalid'), false); assert.equal(text.includes('Vegetarian'), false);
  const diet = await rpc('nod_ops_dietary', admin, eventId);
  assert.deepEqual(diet.entries.map(x => x.dietaryRequirements), ['Vegetarian (synthetic)']);
  const { rows } = await db.pool.query(`SELECT action, actor_id FROM nod_ops_private.audit_log WHERE action='dietary.viewed'`);
  assert.equal(rows.length, 1); assert.equal(rows[0].actor_id, admin);
});

test('registration requirements drive completion status', { skip }, async () => {
  await rpc('nod_ops_save_event_settings', admin, eventId, 0, { requireClaim: false, requirePhone: true, requireDietaryConfirmation: false });
  await assert.rejects(rpc('nod_ops_save_event_settings', admin, eventId, 0, { requireClaim: false, requirePhone: true, requireDietaryConfirmation: false }), code('NOD82'));
  const p = await rpc('nod_ops_participants', admin, eventId, 1, 'incomplete', null);
  assert.equal(p.summary.incomplete, 6);
  await rpc('nod_ops_save_event_settings', admin, eventId, 1, { requireClaim: false, requirePhone: false, requireDietaryConfirmation: false });
  assert.equal((await rpc('nod_ops_participants', admin, eventId, 1, 'incomplete', null)).summary.incomplete, 0);
});

test('concurrent scans of one ticket check in exactly once; QR payload and wrong event handled', { skip }, async () => {
  const ref = `NOD1:${tickets[1].qr_token}`;
  const results = await Promise.all(Array.from({ length: 6 }, () => rpc('nod_ops_checkin', editor, eventId, ref)));
  assert.equal(results.filter(r => r.result === 'checked_in').length, 1);
  assert.equal(results.filter(r => r.result === 'already_checked_in').length, 5);
  assert.equal((await rpc('nod_ops_checkin', editor, eventId, String(tickets[2].ticket_number))).result, 'checked_in');
  assert.equal((await rpc('nod_ops_checkin', editor, eventId, '999999999')).result, 'not_found');
  assert.equal((await rpc('nod_ops_checkin', editor, eventId, 'garbage')).result, 'not_found');
  const other = await seedEvent(db.pool);
  assert.equal((await rpc('nod_ops_checkin', admin, other.eventId, String(tickets[3].ticket_number))).result, 'wrong_event');
  const { rows: [{ n }] } = await db.pool.query(`SELECT count(*)::int n FROM nod_ops_private.audit_log WHERE action='ticket.checked_in'`);
  assert.equal(n, 2);
  const card = results.find(r => r.result === 'checked_in').ticket;
  assert.equal(JSON.stringify(card).includes('@'), false, 'check-in card has no contact data');
});

test('check-in correction requires an organiser and a reason, and is audited', { skip }, async () => {
  await assert.rejects(rpc('nod_ops_checkin_undo', outsider, tickets[1].id, 'Scanned wrong person'), code('NOD80'));
  await assert.rejects(rpc('nod_ops_checkin_undo', admin, tickets[1].id, ' '), code('NOD81'));
  const r = await rpc('nod_ops_checkin_undo', admin, tickets[1].id, 'Scanned wrong person');
  assert.equal(r.ticket.status, 'valid');
  await assert.rejects(rpc('nod_ops_checkin_undo', admin, tickets[1].id, 'Again'), code('NOD82'));
  const { rows } = await db.pool.query(`SELECT details FROM nod_ops_private.audit_log WHERE action='ticket.checkin_reverted'`);
  assert.equal(rows[0].details.reason, 'Scanned wrong person');
});

test('cancelled events refuse check-in', { skip }, async () => {
  const ev = await seedEvent(db.pool, { types: [{ name: 'X', price: 1000, qty: 5 }] });
  const d = await draft(db.pool, ev.eventId, [{ ticketTypeId: ev.ticketTypes[0], quantity: 1 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  await db.pool.query(`UPDATE public.events SET status='cancelled' WHERE id=$1`, [ev.eventId]);
  const { rows: [t] } = await db.pool.query('SELECT ticket_number FROM public.tickets WHERE event_id=$1', [ev.eventId]);
  assert.equal((await rpc('nod_ops_checkin', admin, ev.eventId, String(t.ticket_number))).result, 'event_not_active');
});

test('teams: four colours, unique names, single assignment, previewed distribution never overwrites', { skip }, async () => {
  const { colours } = await rpc('nod_ops_teams', admin, eventId);
  for (const name of ['Red', 'Yellow', 'Blue', 'Green']) assert.ok(colours.some(c => c.name === name), name);
  const ids = [];
  for (const c of colours.slice(0, 4)) ids.push((await rpc('nod_ops_save_team', editor, eventId, null, `Team ${c.name}`, c.id)).teamId);
  await assert.rejects(rpc('nod_ops_save_team', editor, eventId, null, 'team red', null), code('NOD82'));
  await rpc('nod_ops_assign_team', editor, eventId, tickets[0].id, ids[0]);
  await rpc('nod_ops_assign_team', editor, eventId, tickets[0].id, ids[1]);
  const { rows } = await db.pool.query('SELECT team_id FROM public.team_assignments WHERE ticket_id=$1', [tickets[0].id]);
  assert.deepEqual(rows.map(r => r.team_id), [ids[1]]);
  const preview = await rpc('nod_ops_distribute_teams', editor, eventId, false, null);
  assert.equal(preview.unassigned, 5); assert.equal(preview.applied, false);
  assert.equal((await rpc('nod_ops_teams', admin, eventId)).unassigned, 5, 'preview changes nothing');
  await assert.rejects(rpc('nod_ops_distribute_teams', editor, eventId, true, 4), code('NOD82'));
  await rpc('nod_ops_distribute_teams', editor, eventId, true, 5);
  const t = await rpc('nod_ops_teams', admin, eventId);
  assert.equal(t.unassigned, 0);
  assert.deepEqual(t.teams.map(x => x.size).sort(), [1, 2, 2, 1].sort());
  const { rows: [kept] } = await db.pool.query('SELECT team_id FROM public.team_assignments WHERE ticket_id=$1', [tickets[0].id]);
  assert.equal(kept.team_id, ids[1], 'manual assignment preserved');
  await assert.rejects(rpc('nod_ops_delete_team', admin, eventId, ids[1]), code('NOD82'));
});

test('schedule: validation, conflict warnings, draft privacy and private notes', { skip }, async () => {
  const { rows: [ev] } = await db.pool.query('SELECT starts_at FROM public.events WHERE id=$1', [eventId]);
  const at = h => new Date(ev.starts_at.getTime() + h * 3600e3).toISOString();
  const { teams } = await rpc('nod_ops_teams', admin, eventId);
  const base = { title: 'Round 1', description: null, location: 'Field A', gameId: null, teamIds: [teams[0].id], published: true, notes: 'Bring spare batteries' };
  await assert.rejects(rpc('nod_ops_save_schedule_entry', editor, eventId, null, { ...base, startsAt: at(2), endsAt: at(1) }), code('NOD81'));
  const a = await rpc('nod_ops_save_schedule_entry', editor, eventId, null, { ...base, startsAt: at(1), endsAt: at(2) });
  const b = await rpc('nod_ops_save_schedule_entry', editor, eventId, null, { ...base, title: 'Round 2 (draft)', published: false, startsAt: at(1.5), endsAt: at(2.5) });
  assert.deepEqual(b.conflicts.map(c => c.kind).sort(), ['location', 'team']);
  const anonRows = await asRole(db.pool, 'anon', null, c => c.query('SELECT * FROM public.event_schedule WHERE event_id=$1', [eventId]));
  assert.deepEqual(anonRows.rows.map(r => r.id), [a.entryId], 'draft entry hidden from public');
  assert.equal(JSON.stringify(anonRows.rows).includes('batteries'), false, 'private notes never in public table');
  const sched = await rpc('nod_ops_schedule', editor, eventId);
  assert.equal(sched.entries.length, 2); assert.equal(sched.conflicts.length, 2);
  await assert.rejects(asRole(db.pool, 'anon', null, c => c.query(`INSERT INTO public.event_schedule(event_id,title,starts_at,sort_order) VALUES ($1,'x',now(),0)`, [eventId])), code('42501'));
});

test('participants manage only their own ticket information, before the event', { skip }, async () => {
  const owner = await seedActor(db.pool, null); const stranger = await seedActor(db.pool, null);
  await db.pool.query('UPDATE public.tickets SET claimed_by=$1, claimed_at=now() WHERE id=$2', [owner, tickets[4].id]);
  const mine = await rpc('nod_participant_tickets', owner);
  assert.equal(mine.tickets.length, 1); assert.equal(mine.tickets[0].ticketNumber, Number(tickets[4].ticket_number));
  assert.ok(mine.tickets[0].qrToken);
  assert.equal(mine.tickets[0].team, null, 'unconfirmed team proposal is not shown to the participant');
  await rpc('nod_ops_confirm_teams', admin, eventId);
  assert.ok((await rpc('nod_participant_tickets', owner)).tickets[0].team, 'confirmed team visible to participant');
  assert.equal((await rpc('nod_participant_tickets', stranger)).tickets.length, 0);
  const fields = { firstName: 'Fictional', lastName: 'Player', phone: '+31 6 0000 0000', dietaryRequirements: 'None', dietaryConfirmed: true };
  await assert.rejects(rpc('nod_participant_update', stranger, tickets[4].id, fields), code('NOD83'));
  await assert.rejects(rpc('nod_participant_update', owner, tickets[4].id, { ...fields, extra: 1 }), code('NOD81'));
  await rpc('nod_participant_update', owner, tickets[4].id, fields);
  const after = (await rpc('nod_participant_tickets', owner)).tickets[0];
  assert.equal(after.participant.firstName, 'Fictional'); assert.equal(after.participant.dietaryConfirmed, true);
  await db.pool.query(`UPDATE public.events SET starts_at = now() - interval '1 hour' WHERE id=$1`, [eventId]);
  await assert.rejects(rpc('nod_participant_update', owner, tickets[4].id, fields), code('NOD82'));
  await db.pool.query(`UPDATE public.events SET starts_at = now() + interval '30 days', ends_at = now() + interval '30 days 6 hours' WHERE id=$1`, [eventId]);
});

test('waitlist only when sold out, deduplicated, manageable by admins', { skip }, async () => {
  const ev = await seedEvent(db.pool, { capacity: 1, types: [{ name: 'Only', price: 1000, qty: null }] });
  assert.equal((await rpc('nod_waitlist_join', ev.eventId, null, 'fan@example.invalid', 'Fan')).result, 'tickets_available');
  const d = await draft(db.pool, ev.eventId, [{ ticketTypeId: ev.ticketTypes[0], quantity: 1 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  assert.equal((await rpc('nod_waitlist_join', ev.eventId, null, 'Fan@Example.invalid', 'Fan')).result, 'registered');
  assert.equal((await rpc('nod_waitlist_join', ev.eventId, null, 'fan@example.invalid', 'Fan again')).result, 'registered');
  const list = await rpc('nod_ops_waitlist', editor, ev.eventId);
  assert.equal(list.entries.length, 1);
  await assert.rejects(rpc('nod_ops_waitlist_update', outsider, list.entries[0].id, 'contacted', null), code('NOD80'));
  await rpc('nod_ops_waitlist_update', admin, list.entries[0].id, 'contacted', 'Called (synthetic)');
  assert.ok((await rpc('nod_ops_inventory', admin, ev.eventId)).actions.length === 0, 'contacted entries are not waiting');
  await assert.rejects(rpc('nod_waitlist_join', ev.eventId, null, 'not-an-email', 'X'), code('NOD81'));
});

test('A11 admin RPCs: organisers only, and cancellation surfaces remaining actions', { skip }, async () => {
  await assert.rejects(rpc('nod_admin_dashboard', outsider), code('NOD80'));
  assert.equal((await rpc('nod_admin_dashboard', editor)).success, true, 'every organiser can manage events');
  assert.equal((await rpc('nod_admin_dashboard', admin)).success, true);
  const { rows: [{ version }] } = await db.pool.query('SELECT version FROM public.events WHERE id=$1', [eventId]);
  const ev = (await rpc('nod_admin_event', admin, eventId)).event;
  const input = Object.fromEntries(['name','slug','short_description','description','starts_at','ends_at','capacity','status','catering_included',
    'featured_image_url','location_id','event_type','registration_opens_at','registration_closes_at','organizer_notes'].map(k => [k, ev[k] ?? null]));
  await rpc('nod_admin_save_event', admin, eventId, version, { ...input, status: 'cancelled' }, true);
  const inv = await rpc('nod_ops_inventory', admin, eventId);
  assert.equal(inv.eventStatus, 'cancelled');
  assert.ok(inv.actions.some(a => a.includes('refunds')), 'paid orders on a cancelled event are flagged');
  const paid = (await rpc('nod_ops_orders', admin, eventId, 1, 'paid', null)).orders[0];
  assert.ok(paid.warnings.includes('event_cancelled_with_payment'));
  const { rows } = await db.pool.query(`SELECT details FROM nod_ops_private.audit_log WHERE action='event.changed' AND event_id=$1`, [eventId]);
  assert.ok(rows.some(r => JSON.stringify(r.details.status) === '["published","cancelled"]'));
  const tix = await db.pool.query(`SELECT count(*)::int n FROM public.tickets WHERE event_id=$1 AND status::text IN ('valid','checked_in')`, [eventId]);
  assert.equal(tix.rows[0].n, 6, 'cancellation preserves existing tickets');
});

test('audit log is readable by finance and contains no claim secrets', { skip }, async () => {
  const a = await rpc('nod_ops_audit', finance, null, 1);
  assert.ok(a.entries.length > 5);
  const { rows } = await db.pool.query(`SELECT claim_token_hash FROM public.tickets WHERE claim_token_hash IS NOT NULL LIMIT 1`);
  if (rows[0]) assert.equal(JSON.stringify(a).includes(rows[0].claim_token_hash), false);
  await assert.rejects(rpc('nod_ops_audit', outsider, null, 1), code('NOD80'));
  assert.ok(uuid());
});
