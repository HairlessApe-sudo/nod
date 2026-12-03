// Synthetic fixtures for real-PostgreSQL tests. Clearly fictional data only.
import crypto from 'node:crypto';
export const hex = () => crypto.randomBytes(32).toString('hex');
export const uuid = () => crypto.randomUUID();

export async function seedEvent(pool, { capacity = null, status = 'published', startsInDays = 30, types = [{ name: 'Standard', price: 2500, qty: null }] } = {}) {
  const slug = `synthetic-${crypto.randomBytes(5).toString('hex')}`;
  const { rows: [event] } = await pool.query(
    `INSERT INTO public.events(name, slug, short_description, description, location_name, location_address, starts_at, ends_at, capacity, status, catering_included)
     VALUES ('Synthetic Battle', $1, 'Fictional test event', 'Fictional test event description', 'Test Arena', 'Teststraat 1, Testdorp',
       now() + make_interval(days => $2), now() + make_interval(days => $2, hours => 6), $3, $4::public.event_status, false) RETURNING id`,
    [slug, startsInDays, capacity, status]);
  const ticketTypes = [];
  for (const t of types) {
    const { rows: [tt] } = await pool.query(
      `INSERT INTO public.ticket_types(event_id, name, description, price_cents, quantity_available, active, catering_included)
       VALUES ($1, $2, 'Synthetic', $3, $4, true, false) RETURNING id`, [event.id, t.name, t.price, t.qty]);
    ticketTypes.push(tt.id);
  }
  return { eventId: event.id, slug, ticketTypes };
}

export const holder = (n, purchaser = false) => ({ firstName: `Test${n}`, lastName: 'Player', email: `player${n}@example.invalid`, phone: '', dietaryRequirements: '', isPurchaser: purchaser });

export async function serviceCall(pool, sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN'); await c.query('SET LOCAL ROLE service_role');
    const r = await c.query(sql, params); await c.query('COMMIT'); return r;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

export async function draft(pool, eventId, items, { key = hex(), seconds = 900, holders, email = 'buyer@example.invalid', name } = {}) {
  const count = items.reduce((s, i) => s + i.quantity, 0);
  const request = { eventId, ...(name === undefined ? {} : { customerName: name }), customerEmail: email, customerPhone: '', items,
    holders: holders ?? Array.from({ length: count }, (_, i) => holder(i + 1, i === 0)) };
  const { rows: [r] } = await serviceCall(pool, 'SELECT public.create_checkout_draft($1,$2,$3,$4::jsonb,$5) AS d',
    ['a'.repeat(64), key, crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex'), JSON.stringify(request), seconds]);
  return r.d;
}

export async function claimsFor(pool, orderId) {
  const { rows } = await pool.query(`SELECT oh.id FROM public.order_holders oh WHERE oh.order_id=$1
    AND NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_holder_id=oh.id) ORDER BY oh.sequence_number`, [orderId]);
  const now = new Date();
  return rows.map(r => ({ holderId: r.id, tokenHash: hex(), createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 14 * 864e5).toISOString() }));
}

export async function pay(pool, orderId, { providerPaymentId = `tr_synthetic_${crypto.randomBytes(5).toString('hex')}`, amount, provider = 'development' } = {}) {
  const claims = await claimsFor(pool, orderId);
  const { rows } = await serviceCall(pool, `SELECT * FROM public.fulfill_paid_order($1,$2,$3,'test',$4,0,0,'{}'::jsonb,now(),$5::jsonb)`,
    [orderId, provider, providerPaymentId, amount, JSON.stringify(claims)]);
  return rows;
}

export async function counts(pool, orderId) {
  const { rows: [r] } = await pool.query(`SELECT o.status::text, o.inventory_state, o.inventory_review,
     (SELECT count(*)::int FROM public.tickets t WHERE t.order_id=o.id) AS tickets,
     (SELECT count(*)::int FROM public.payments p WHERE p.order_id=o.id) AS payments
     FROM public.orders o WHERE o.id=$1`, [orderId]);
  return r;
}

// Seed an active profile with the given user_role; returns the actor (auth user) id.
export async function seedActor(pool, role = 'admin') {
  const id = uuid();
  await pool.query(`INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES ($1, $2, '{"full_name":"Synthetic Staff"}')`, [id, `staff-${id.slice(0, 8)}@example.invalid`]);
  if (role) await pool.query(`INSERT INTO public.profile_roles(profile_id, role) VALUES ($1, $2::public.user_role)`, [id, role]);
  return id;
}
