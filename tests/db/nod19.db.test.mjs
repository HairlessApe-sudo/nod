// REAL PostgreSQL 17 tests for 20261203120000_nod19_organisers_hardening.sql. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createScratchDatabase, skipReason, asRole } from '../helpers/local-db.mjs';
import { seedEvent, draft, pay, seedActor, serviceCall } from '../helpers/db-fixtures.mjs';

const skip = skipReason();
let db, organiser, outsider, ev, tickets;
const rpc = async (fn, ...args) => (await serviceCall(db.pool, `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) AS r`, args)).rows[0].r;
const code = c => e => e.code === c;
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

test.before(async () => {
  if (skip) return;
  db = await createScratchDatabase();
  organiser = await seedActor(db.pool, 'finance'); outsider = await seedActor(db.pool, null);
  ev = await seedEvent(db.pool, { capacity: 30, types: [{ name: 'Player', price: 3500, qty: 20 }] });
  const d = await draft(db.pool, ev.eventId, [{ ticketTypeId: ev.ticketTypes[0], quantity: 8 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  await db.pool.query(`UPDATE public.payments SET provider_fee_cents = 29 WHERE order_id = $1`, [d.orderId]);
  tickets = (await db.pool.query('SELECT id, ticket_number FROM public.tickets WHERE event_id=$1 ORDER BY ticket_number', [ev.eventId])).rows;
});
test.after(async () => { await db?.drop(); });

test('browser roles hold no write privileges on any public table, and new objects are private by default', { skip }, async () => {
  const { rows } = await db.pool.query(`SELECT c.relname, r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN (VALUES ('anon'),('authenticated')) r(rolname)
    WHERE n.nspname='public' AND c.relkind IN ('r','v') AND (has_table_privilege(r.rolname, c.oid, 'INSERT') OR has_table_privilege(r.rolname, c.oid, 'DELETE')
      OR has_table_privilege(r.rolname, c.oid, 'TRUNCATE') OR has_table_privilege(r.rolname, c.oid, 'REFERENCES') OR has_table_privilege(r.rolname, c.oid, 'TRIGGER'))`);
  assert.deepEqual(rows, []);
  const upd = await db.pool.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'
    AND (has_any_column_privilege('anon', c.oid, 'UPDATE') OR has_any_column_privilege('authenticated', c.oid, 'UPDATE'))`);
  assert.deepEqual(upd.rows.map(r => r.relname), ['profiles']);
  const fns = await db.pool.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')) ORDER BY 1`);
  assert.deepEqual(fns.rows.map(r => r.proname), ['guard_profile_person_ownership', 'nod_public_availability']);
  await db.pool.query('CREATE TABLE public.zz_default_probe(i int); CREATE FUNCTION public.zz_default_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
  const probe = await db.pool.query(`SELECT has_table_privilege('anon','public.zz_default_probe','SELECT') t, has_function_privilege('anon','public.zz_default_fn()','EXECUTE') f`);
  assert.deepEqual(probe.rows[0], { t: false, f: false });
  await db.pool.query('DROP TABLE public.zz_default_probe; DROP FUNCTION public.zz_default_fn()');
});

test('participants can edit their own name but can never grant themselves a role or touch tickets', { skip }, async () => {
  const me = await seedActor(db.pool, null);
  await asRole(db.pool, 'authenticated', me, c => c.query(`UPDATE public.profiles SET full_name = 'Renamed Player' WHERE id = $1`, [me]));
  assert.equal((await db.pool.query('SELECT full_name FROM public.profiles WHERE id=$1', [me])).rows[0].full_name, 'Renamed Player');
  await assert.rejects(asRole(db.pool, 'authenticated', me, c => c.query(`INSERT INTO public.profile_roles(profile_id, role) VALUES ($1, 'owner')`, [me])), code('42501'));
  await assert.rejects(asRole(db.pool, 'authenticated', me, c => c.query(`UPDATE public.profiles SET active = true WHERE id = $1`, [me])), code('42501'));
  await assert.rejects(asRole(db.pool, 'authenticated', me, c => c.query(`UPDATE public.tickets SET claimed_by = $1`, [me])), code('42501'));
  await assert.rejects(asRole(db.pool, 'anon', null, c => c.query(`SELECT * FROM public.payments`)), code('42501'));
  const pub = await asRole(db.pool, 'anon', null, c => c.query(`SELECT public.nod_public_availability($1) a`, [ev.eventId]));
  assert.equal(pub.rows[0].a.success, true);
});

test('every organiser role can manage; people without a role cannot', { skip }, async () => {
  assert.equal((await rpc('nod_admin_access', organiser)).authorized, true);
  await assert.rejects(rpc('nod_admin_access', outsider), code('NOD80'));
  await assert.rejects(rpc('nod_ops_overview', outsider), code('NOD80'));
});

test('public sees published, sold out, cancelled and completed events; drafts stay private', { skip }, async () => {
  const ids = {};
  for (const status of ['draft', 'sold_out', 'cancelled', 'completed']) ids[status] = (await seedEvent(db.pool, { status })).eventId;
  const { rows } = await asRole(db.pool, 'anon', null, c => c.query('SELECT id, status::text FROM public.events'));
  const seen = new Set(rows.map(r => r.id));
  assert.equal(seen.has(ids.draft), false);
  for (const s of ['sold_out', 'cancelled', 'completed']) assert.ok(seen.has(ids[s]), s);
});

test('team planner: proposals can be regenerated, manual moves are preserved, confirmation locks and publishes', { skip }, async () => {
  assert.equal((await rpc('nod_ops_setup_teams', organiser, ev.eventId, 4)).created, 4);
  assert.equal((await rpc('nod_ops_setup_teams', organiser, ev.eventId, 4)).created, 0, 'idempotent');
  const { teams } = await rpc('nod_ops_teams', organiser, ev.eventId);
  assert.deepEqual(teams.map(t => t.colourName).sort(), ['Blue', 'Green', 'Red', 'Yellow']);
  await rpc('nod_ops_assign_team', organiser, ev.eventId, tickets[0].id, teams[0].id);
  const first = await rpc('nod_ops_regenerate_teams', organiser, ev.eventId);
  assert.equal(first.unassigned, 7);
  const again = await rpc('nod_ops_regenerate_teams', organiser, ev.eventId);
  assert.equal(again.replacedProposals, 7);
  const sizes = (await rpc('nod_ops_teams', organiser, ev.eventId)).teams.map(t => Number(t.size));
  assert.equal(sizes.reduce((a, b) => a + b, 0), 8); assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, 'balanced');
  const { rows: [manual] } = await db.pool.query('SELECT team_id, locked FROM public.team_assignments WHERE ticket_id=$1', [tickets[0].id]);
  assert.deepEqual([manual.team_id, manual.locked], [teams[0].id, true]);
  assert.equal((await rpc('nod_ops_confirm_teams', organiser, ev.eventId)).confirmed, 7);
  assert.equal((await rpc('nod_ops_regenerate_teams', organiser, ev.eventId)).replacedProposals, 0, 'confirmed teams are never regenerated');
});

test('duplicate copies structure only, as a draft with shifted, unpublished programme', { skip }, async () => {
  await rpc('nod_ops_save_event_settings', organiser, ev.eventId, 0, { requireClaim: false, requirePhone: true, requireDietaryConfirmation: true });
  const { rows: [src] } = await db.pool.query('SELECT starts_at FROM public.events WHERE id=$1', [ev.eventId]);
  const { teams } = await rpc('nod_ops_teams', organiser, ev.eventId);
  await rpc('nod_ops_save_schedule_entry', organiser, ev.eventId, null, { title: 'Round 1', startsAt: new Date(src.starts_at.getTime() + 3600e3).toISOString(),
    endsAt: new Date(src.starts_at.getTime() + 7200e3).toISOString(), teamIds: [teams[0].id], published: true, notes: 'private note', location: 'Field A', description: null, gameId: null });
  await rpc('nod_ops_save_expense', organiser, ev.eventId, null, { description: 'Hall rental', date: '2030-01-01', amountCents: 25000, category: 'venue', estimate: false });
  await rpc('nod_waitlist_join', ev.eventId, null, 'w@example.invalid', 'W').catch(() => {});
  const newStart = new Date(src.starts_at.getTime() + 60 * 864e5);
  const dup = await rpc('nod_ops_duplicate_event', organiser, ev.eventId, 'Synthetic Battle II', 'synthetic-battle-ii', newStart.toISOString(), null);
  await assert.rejects(rpc('nod_ops_duplicate_event', organiser, ev.eventId, 'Again', 'synthetic-battle-ii', newStart.toISOString(), null), code('NOD82'));
  await assert.rejects(rpc('nod_ops_duplicate_event', organiser, ev.eventId, 'Past', 'synthetic-past', '2001-01-01T00:00:00Z', null), code('NOD81'));
  const id = dup.eventId;
  const q = async sql => (await db.pool.query(sql, [id])).rows[0].n;
  assert.equal((await db.pool.query('SELECT status::text s FROM public.events WHERE id=$1', [id])).rows[0].s, 'draft');
  for (const [table, n] of [['public.orders o WHERE o.inventory_event_id', 0], ['public.tickets t WHERE t.event_id', 0], ['public.team_assignments x WHERE x.event_id', 0],
    ['nod_ops_private.waitlist x WHERE x.event_id', 0], ['nod_ops_private.event_expenses x WHERE x.event_id', 0], ['nod_ops_private.audit_log x WHERE x.action <> \'event.duplicated\' AND x.event_id', 0],
    ['public.ticket_types x WHERE x.sales_start IS NULL AND x.event_id', 1], ['public.event_teams x WHERE x.event_id', 4], ['public.event_schedule x WHERE NOT x.published AND x.event_id', 1]])
    assert.equal(Number(await q(`SELECT count(*)::int n FROM ${table} = $1`)), n, table);
  const { rows: [entry] } = await db.pool.query(`SELECT s.starts_at, (SELECT count(*)::int FROM public.event_schedule_teams st JOIN public.event_teams et ON et.id = st.team_id WHERE st.schedule_id = s.id AND et.event_id = $1) teams,
    (SELECT notes FROM nod_ops_private.schedule_notes n WHERE n.schedule_id = s.id) notes FROM public.event_schedule s WHERE s.event_id = $1`, [id]);
  assert.ok(Math.abs(entry.starts_at.getTime() - (newStart.getTime() + 3600e3)) <= 1, 'programme shifted with the event');
  assert.deepEqual([entry.teams, entry.notes], [1, 'private note']);
  const p = await rpc('nod_ops_participants', organiser, id, 1, 'all', null);
  assert.equal(p.settings.requirePhone, true, 'registration requirements copied');
});

test('finance summary uses exact cents, separates estimates and exports bookkeeping lines', { skip }, async () => {
  await rpc('nod_ops_save_expense', organiser, ev.eventId, null, { description: 'Foam darts', date: '2030-01-02', amountCents: 4999, category: 'materials', estimate: true });
  await assert.rejects(rpc('nod_ops_save_expense', organiser, ev.eventId, null, { description: 'x', date: '2030-01-02', amountCents: 10.5, category: 'materials', estimate: false }), code('NOD81'));
  const f = await rpc('nod_ops_finance', organiser, ev.eventId);
  assert.deepEqual([f.summary.ticketsSold, f.summary.grossConfirmedCents, f.summary.providerFeesCents, f.summary.netReceivedCents], [8, 28000, 29, 27971]);
  assert.deepEqual([f.summary.expensesCents, f.summary.estimatedExpensesCents, f.summary.venueCostsCents, f.summary.resultCents, f.summary.isEstimate], [25000, 4999, 25000, 27971 - 25000 - 4999, true]);
  assert.equal(f.orders.length, 1); assert.equal(f.expenses.length, 2);
  await assert.rejects(rpc('nod_ops_finance', outsider, ev.eventId), code('NOD80'));
});

test('guest ticket links: hashed, scoped to one ticket, revocable, and cannot reach other tickets', { skip }, async () => {
  const a = (await rpc('nod_ops_ticket_link', organiser, tickets[1].id)).token;
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM nod_ops_private.ticket_links WHERE token_hash = $1', [a])).rows[0].n, 0, 'raw token never stored');
  const mine = await rpc('nod_guest_ticket', sha(a));
  assert.equal(Number(mine.ticket.ticketNumber), Number(tickets[1].ticket_number));
  await rpc('nod_guest_ticket_update', sha(a), { firstName: 'Guest', lastName: 'Player', phone: null, dietaryRequirements: 'None', dietaryConfirmed: true });
  await assert.rejects(rpc('nod_guest_ticket', sha('guessed')), code('NOD83'));
  await assert.rejects(rpc('nod_guest_ticket', a), code('NOD83'), 'raw token is not a hash');
  const b = (await rpc('nod_ops_ticket_link', organiser, tickets[1].id)).token;
  await assert.rejects(rpc('nod_guest_ticket', sha(a)), code('NOD83'), 'reissuing revokes the old link');
  assert.equal(Number((await rpc('nod_guest_ticket', sha(b))).ticket.ticketNumber), Number(tickets[1].ticket_number));
  await db.pool.query(`UPDATE nod_ops_private.ticket_links SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(b)]);
  await assert.rejects(rpc('nod_guest_ticket', sha(b)), code('NOD83'), 'expired');
  await assert.rejects(rpc('nod_ops_ticket_link', outsider, tickets[2].id), code('NOD80'));
});

test('registration reminders: only incomplete, deduplicated, stop on completion or cancellation; outbox claims once', { skip }, async () => {
  await db.pool.query(`UPDATE public.events SET starts_at = now() + interval '2 days', ends_at = now() + interval '2 days 6 hours' WHERE id = $1`, [ev.eventId]);
  const first = await rpc('nod_queue_registration_reminders', new Date().toISOString());
  const second = await rpc('nod_queue_registration_reminders', new Date().toISOString());
  assert.ok(first.queued > 0); assert.equal(second.queued, 0, 'no duplicates');
  const { rows: per } = await db.pool.query(`SELECT ticket_id, count(*)::int n FROM nod_ops_private.email_outbox GROUP BY 1 HAVING count(*) > 2`);
  assert.deepEqual(per, []);
  // Complete one registration: its pending reminders are cancelled on the next run.
  const target = tickets[3].id;
  await db.pool.query(`UPDATE public.tickets SET holder_phone = '+31 6 1111 1111' WHERE id = $1`, [target]);
  await db.pool.query(`INSERT INTO nod_ops_private.ticket_registration(ticket_id, dietary_confirmed_at) VALUES ($1, now()) ON CONFLICT (ticket_id) DO UPDATE SET dietary_confirmed_at = now()`, [target]);
  await rpc('nod_queue_registration_reminders', new Date().toISOString());
  const { rows: [t] } = await db.pool.query(`SELECT count(*) FILTER (WHERE status='pending')::int pending FROM nod_ops_private.email_outbox WHERE ticket_id = $1`, [target]);
  assert.equal(t.pending, 0);
  const payloads = await db.pool.query(`SELECT payload::text p FROM nod_ops_private.email_outbox`);
  assert.equal(payloads.rows.some(r => /None|Vegetarian|dietary/i.test(r.p)), false, 'no dietary data in messages');
  const [c1, c2] = await Promise.all([rpc('nod_claim_outbox', 50), rpc('nod_claim_outbox', 50)]);
  const ids1 = c1.messages.map(m => m.id), ids2 = c2.messages.map(m => m.id);
  assert.equal(ids1.filter(i => ids2.includes(i)).length, 0, 'concurrent workers never claim the same message');
  for (const m of [...c1.messages, ...c2.messages]) await rpc('nod_finish_outbox', m.id, 'suppressed', 'delivery disabled');
  assert.equal((await rpc('nod_claim_outbox', 50)).messages.length, 0);
  await db.pool.query(`UPDATE public.events SET status = 'cancelled' WHERE id = $1`, [ev.eventId]);
  assert.equal((await rpc('nod_queue_registration_reminders', new Date().toISOString())).queued, 0, 'cancelled events get no reminders');
  assert.equal((await rpc('nod_ops_notify_event', organiser, ev.eventId, 'event_cancelled', 'Sorry, the event is cancelled.')).queued, 1, 'one message per purchaser');
  await db.pool.query(`UPDATE public.events SET status = 'published' WHERE id = $1`, [ev.eventId]);
});

test('dietary retention clears only eligible events after 30 days, honours exceptions and keeps records', { skip }, async () => {
  const old = await seedEvent(db.pool, { startsInDays: 1, types: [{ name: 'X', price: 1000, qty: 5 }] });
  const d = await draft(db.pool, old.eventId, [{ ticketTypeId: old.ticketTypes[0], quantity: 2 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  await db.pool.query(`UPDATE public.tickets SET dietary_requirements = 'Vegan (synthetic)' WHERE event_id = $1`, [old.eventId]);
  await db.pool.query(`UPDATE public.tickets SET dietary_requirements = 'Halal (synthetic)' WHERE event_id = $1`, [ev.eventId]);
  const { rows: [e] } = await db.pool.query('SELECT ends_at FROM public.events WHERE id=$1', [old.eventId]);
  const at = days => new Date(e.ends_at.getTime() + days * 864e5).toISOString();
  assert.equal((await rpc('nod_purge_expired_dietary', at(29), true)).tickets, 0, 'not yet eligible');
  await rpc('nod_ops_retain_dietary', organiser, old.eventId, at(40), 'Allergy follow-up with venue');
  assert.equal((await rpc('nod_purge_expired_dietary', at(30.5), false)).tickets, 0, 'exception honoured');
  await rpc('nod_ops_retain_dietary', organiser, old.eventId, null, null);
  const dry = await rpc('nod_purge_expired_dietary', at(30.5), false);
  assert.equal(dry.tickets, 2);
  assert.equal((await db.pool.query(`SELECT count(*)::int n FROM public.tickets WHERE event_id=$1 AND dietary_requirements <> ''`, [old.eventId])).rows[0].n, 2, 'dry run changes nothing');
  const res = await rpc('nod_purge_expired_dietary', at(30.5), true);
  assert.equal(res.tickets, 2);
  const { rows: [after] } = await db.pool.query(`SELECT count(*)::int total, count(*) FILTER (WHERE dietary_requirements <> '')::int diet,
    (SELECT count(*)::int FROM public.orders WHERE inventory_event_id = $1) orders FROM public.tickets WHERE event_id = $1`, [old.eventId]);
  assert.deepEqual(after, { total: 2, diet: 0, orders: 1 }, 'tickets and orders preserved, dietary cleared');
  assert.ok((await db.pool.query(`SELECT count(*)::int n FROM public.tickets WHERE event_id=$1 AND dietary_requirements <> ''`, [ev.eventId])).rows[0].n > 0, 'other events untouched');
  const audit = await db.pool.query(`SELECT details::text d FROM nod_ops_private.audit_log WHERE action = 'dietary.retention_cleared'`);
  assert.equal(audit.rows.some(r => /Vegan|Halal/.test(r.d)), false, 'audit holds counts only');
});

test('organiser overview lists actionable counts for upcoming events', { skip }, async () => {
  const o = await rpc('nod_ops_overview', organiser);
  const mine = o.events.find(x => x.id === ev.eventId);
  assert.ok(mine);
  for (const k of ['sold', 'held', 'participants', 'incompleteRegistrations', 'withoutTeam', 'unpublishedProgramme', 'paymentsNeedingAttention']) assert.equal(typeof mine[k], 'number', k);
  assert.equal(mine.sold, 8);
});

test('archiving hides only finished or cancelled events from the public, reversibly and audited', { skip }, async () => {
  const e = await seedEvent(db.pool, { status: 'published' });
  await assert.rejects(rpc('nod_ops_archive_event', organiser, e.eventId, true), code('NOD81'), 'live events cannot be archived');
  await assert.rejects(rpc('nod_ops_archive_event', outsider, e.eventId, true), code('NOD80'));
  await db.pool.query(`UPDATE public.events SET status = 'completed' WHERE id = $1`, [e.eventId]);
  const visible = async () => (await asRole(db.pool, 'anon', null, c => c.query('SELECT 1 FROM public.events WHERE id = $1', [e.eventId]))).rowCount === 1;
  assert.equal(await visible(), true, 'completed events stay public');
  assert.equal((await rpc('nod_ops_archive_event', organiser, e.eventId, true)).archived, true);
  assert.equal(await visible(), false, 'archived events are hidden');
  await assert.rejects(asRole(db.pool, 'authenticated', outsider, c => c.query('UPDATE public.events SET archived_at = NULL WHERE id = $1', [e.eventId])), code('42501'));
  await rpc('nod_ops_archive_event', organiser, e.eventId, false);
  assert.equal(await visible(), true, 'un-archiving restores visibility');
  await rpc('nod_ops_archive_event', organiser, e.eventId, true);
  await db.pool.query(`UPDATE public.events SET status = 'published' WHERE id = $1`, [e.eventId]);
  assert.equal((await db.pool.query('SELECT archived_at FROM public.events WHERE id = $1', [e.eventId])).rows[0].archived_at, null, 'reopening un-archives');
  const audit = await db.pool.query(`SELECT action FROM nod_ops_private.audit_log WHERE event_id = $1 AND action LIKE 'event.%archived' ORDER BY id`, [e.eventId]);
  assert.deepEqual(audit.rows.map(r => r.action), ['event.archived', 'event.unarchived', 'event.archived']);
});

test('SMTP delivery outcomes: known failures retry, unknown outcomes are never resent, rejections are final', { skip }, async () => {
  const e = await seedEvent(db.pool, { startsInDays: 20, types: [{ name: 'P', price: 1500, qty: 10 }] });
  for (const n of [1, 2, 3]) {
    const d = await draft(db.pool, e.eventId, [{ ticketTypeId: e.ticketTypes[0], quantity: 1 }], { email: `buyer${n}@example.invalid` });
    await pay(db.pool, d.orderId, { amount: d.totalCents });
  }
  assert.equal((await rpc('nod_ops_notify_event', organiser, e.eventId, 'event_update', 'Programme online')).queued, 3);
  const mine = m => m.payload?.eventSlug === e.slug;
  const first = (await rpc('nod_claim_outbox', 50)).messages.filter(mine);
  assert.equal(first.length, 3);
  const [a, b, c] = first;
  await rpc('nod_finish_outbox', a.id, 'failed', 'connection refused before hand-over');
  await rpc('nod_finish_outbox', b.id, 'rejected', '550 mailbox unavailable');
  // c: the worker "crashes" mid-send; its lease expires.
  await db.pool.query(`UPDATE nod_ops_private.email_outbox SET locked_until = now() - interval '1 minute' WHERE id = $1`, [c.id]);
  const second = (await rpc('nod_claim_outbox', 50)).messages.filter(mine).map(m => m.id);
  assert.deepEqual(second, [a.id], 'only the known pre-hand-over failure is retried');
  const { rows } = await db.pool.query(`SELECT id, status FROM nod_ops_private.email_outbox WHERE id = ANY($1) ORDER BY id`, [[a.id, b.id, c.id]]);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, r.status])), { [a.id]: 'processing', [b.id]: 'rejected', [c.id]: 'uncertain' });
  await rpc('nod_finish_outbox', a.id, 'uncertain', 'connection lost after DATA');
  assert.equal((await rpc('nod_claim_outbox', 50)).messages.filter(mine).length, 0, 'uncertain messages are never resent automatically');
  assert.ok((await rpc('nod_ops_overview', organiser)).emailsUncertain >= 2);
  await assert.rejects(rpc('nod_finish_outbox', a.id, 'pending', null), code('NOD81'));
});

test('purchaser name is stored and shown to organisers; older clients without it still work', { skip }, async () => {
  const e = await seedEvent(db.pool, { types: [{ name: 'P', price: 1000, qty: 10 }] });
  const withName = await draft(db.pool, e.eventId, [{ ticketTypeId: e.ticketTypes[0], quantity: 1 }], { name: '  Synthetic Buyer ' });
  const without = await draft(db.pool, e.eventId, [{ ticketTypeId: e.ticketTypes[0], quantity: 1 }]);
  const { rows } = await db.pool.query('SELECT id, customer_name FROM public.orders WHERE id = ANY($1)', [[withName.orderId, without.orderId]]);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, r.customer_name])), { [withName.orderId]: 'Synthetic Buyer', [without.orderId]: null });
  assert.equal((await rpc('nod_ops_order', organiser, withName.orderId)).order.purchaserName, 'Synthetic Buyer');
  await assert.rejects(draft(db.pool, e.eventId, [{ ticketTypeId: e.ticketTypes[0], quantity: 1 }], { name: '   ' }), code('NOD90'));
});

test('ticket invitation emails: a send stuck mid-flight is parked as uncertain, never re-claimed', { skip }, async () => {
  const { rows: [o] } = await db.pool.query('SELECT id FROM public.orders LIMIT 1');
  const { rows: [b] } = await db.pool.query(`INSERT INTO public.ticket_email_batches(order_id, recipient_email, status, encrypted_payload, idempotency_key, processing_started_at, attempt_count)
    VALUES ($1, 'buyer@example.invalid', 'processing', 'synthetic-ciphertext', 'synthetic-key-' || gen_random_uuid(), now() - interval '11 minutes', 1)
    ON CONFLICT (order_id) DO UPDATE SET status = 'processing', processing_started_at = now() - interval '11 minutes' RETURNING id`, [o.id]);
  const claimed = await serviceCall(db.pool, 'SELECT id FROM public.claim_ticket_email_batches(25)');
  assert.equal(claimed.rows.some(r => r.id === b.id), false, 'not re-sent');
  const { rows: [after] } = await db.pool.query(`SELECT status, next_attempt_at = 'infinity' parked, last_error FROM public.ticket_email_batches WHERE id = $1`, [b.id]);
  assert.equal(after.status, 'failed'); assert.equal(after.parked, true); assert.match(after.last_error, /^UNCERTAIN/);
});

// Runs last: it moves the sweep clock forward, which expires other events' queued messages too.
test('notifications are held while delivery is off and expire or cancel once outdated, never sent stale', { skip }, async () => {
  const e = await seedEvent(db.pool, { startsInDays: 10, types: [{ name: 'P', price: 2000, qty: 10 }] });
  const d = await draft(db.pool, e.eventId, [{ ticketTypeId: e.ticketTypes[0], quantity: 2 }]);
  await pay(db.pool, d.orderId, { amount: d.totalCents });
  await db.pool.query(`INSERT INTO nod_ops_private.event_settings(event_id, require_phone) VALUES ($1, true)
    ON CONFLICT (event_id) DO UPDATE SET require_phone = true`, [e.eventId]); // phone missing => registration incomplete
  const { rows: [ev2] } = await db.pool.query('SELECT starts_at, ends_at FROM public.events WHERE id = $1', [e.eventId]);
  const counts = async () => Object.fromEntries((await db.pool.query(`SELECT kind || ':' || status k, count(*)::int n FROM nod_ops_private.email_outbox
    WHERE event_id = $1 GROUP BY 1`, [e.eventId])).rows.map(r => [r.k, r.n]));
  assert.equal((await rpc('nod_queue_registration_reminders', new Date().toISOString())).queued, 2, '14-day reminders');
  assert.equal((await rpc('nod_ops_notify_event', organiser, e.eventId, 'event_update', 'Programme published')).queued, 1);
  // Delivery disabled: the cron only sweeps. Valid messages stay pending (held), nothing is discarded.
  const held = await rpc('nod_sweep_outbox', new Date().toISOString());
  assert.ok(held.pending >= 3);
  assert.deepEqual(await counts(), { 'registration_reminder:pending': 2, 'event_update:pending': 1 });
  const exp = (await db.pool.query(`SELECT kind, expires_at FROM nod_ops_private.email_outbox WHERE event_id = $1`, [e.eventId])).rows;
  assert.ok(exp.every(r => r.expires_at.getTime() === (r.kind === 'registration_reminder' ? ev2.starts_at : ev2.ends_at).getTime()), 'expiry recorded per kind');
  // Three days out: the newer 3-day reminder supersedes the held 14-day one (one reminder per ticket, never a burst).
  assert.equal((await rpc('nod_queue_registration_reminders', new Date(ev2.starts_at.getTime() - 2 * 864e5).toISOString())).queued, 2);
  assert.deepEqual(await counts(), { 'registration_reminder:pending': 2, 'registration_reminder:cancelled': 2, 'event_update:pending': 1 });
  // A cancellation notice for an event that is reinstated before delivery is withdrawn.
  await db.pool.query(`UPDATE public.events SET status = 'cancelled' WHERE id = $1`, [e.eventId]);
  assert.equal((await rpc('nod_ops_notify_event', organiser, e.eventId, 'event_cancelled', 'Cancelled')).queued, 1);
  await db.pool.query(`UPDATE public.events SET status = 'published' WHERE id = $1`, [e.eventId]);
  await rpc('nod_sweep_outbox', new Date().toISOString());
  assert.equal((await counts())['event_cancelled:cancelled'], 1);
  // Organisers cannot queue notices about events that have already started/ended.
  const past = await seedEvent(db.pool, { startsInDays: -1 });
  await assert.rejects(rpc('nod_ops_notify_event', organiser, past.eventId, 'event_update', 'Too late'), code('NOD81'));
  // Event starts: reminders expire; the programme update lives until the event ends, then expires.
  await rpc('nod_sweep_outbox', new Date(ev2.starts_at.getTime() + 6e4).toISOString());
  assert.equal((await counts())['registration_reminder:expired'], 2);
  assert.equal((await counts())['event_update:pending'], 1);
  await rpc('nod_sweep_outbox', new Date(ev2.ends_at.getTime() + 6e4).toISOString());
  assert.deepEqual(await counts(), { 'registration_reminder:cancelled': 2, 'registration_reminder:expired': 2, 'event_update:expired': 1, 'event_cancelled:cancelled': 1 });
  // Enabling delivery later: the claim re-validates and hands out nothing outdated for this event.
  const claim = await rpc('nod_claim_outbox', 50);
  assert.equal(claim.messages.some(m => m.payload?.eventSlug === e.slug), false);
});
