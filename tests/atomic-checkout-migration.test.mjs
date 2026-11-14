import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const migration = fileURLToPath(new URL('../supabase/migrations/20261114140000_atomic_checkout_inventory.sql', import.meta.url));
const sql = existsSync(migration) ? readFileSync(migration, 'utf8') : '';
const body = name => {
  const match = sql.match(new RegExp(`CREATE FUNCTION ${name.replaceAll('.', '\\.')}\\([\\s\\S]*?AS \\$fn\\$([\\s\\S]*?)\\$fn\\$;`, 'i'));
  assert.ok(match, `missing executable function ${name}`);
  return match[1];
};
const ordered = (text, ...needles) => {
  let at = -1;
  for (const needle of needles) {
    const next = text.indexOf(needle, at + 1);
    assert.ok(next > at, `missing or out-of-order: ${needle}`);
    at = next;
  }
};
test('proposal is a guarded all-or-nothing migration, never a stub', () => {
  assert.ok(sql.length > 20000, 'full proposal must exist before integration');
  assert.match(sql, /BEGIN;[\s\S]*COMMIT;\s*$/);
  assert.match(sql, /nod.checkout_capacity_semantics/);
  assert.match(sql, /quantity_available_is_total/);
  assert.match(sql, /claim_ticket_for_user\(uuid,text\)/);
  assert.match(sql, /pg_catalog\.pg_enum/);
  assert.match(sql, /pg_catalog\.md5/);
  assert.match(sql, /legacy reconciliation required/);
  assert.doesNotMatch(sql, /\bEXECUTE\s+(?:format|')|WHEN OTHERS|TRUNCATE|DELETE FROM|ALTER TYPE/i);
});
test('one private permanent tombstone entity, no request PII or tokens', () => {
  assert.equal((sql.match(/CREATE TABLE /g) || []).length, 1);
  assert.match(sql, /UNIQUE \(scope_hash, key_hash\)/);
  assert.match(sql, /retry_until[\s\S]*interval '24 hours'/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql, /ALTER TABLE nod_checkout_private\.draft_keys ENABLE ROW LEVEL SECURITY/);
  const table = sql.match(/CREATE TABLE nod_checkout_private\.draft_keys\s*\(([\s\S]*?)\n\);/)?.[1];
  assert.ok(table);
  assert.doesNotMatch(table, /email|phone|payload jsonb|token|request jsonb/i);
});
test('SQL validates bounded normalized body before touching inventory', () => {
  const b = body('public.create_checkout_draft');
  ordered(b, '131072', 'jsonb_typeof', 'jsonb_array_elements', 'pg_advisory_xact_lock', 'FOR UPDATE', 'INSERT INTO public.orders');
  for (const literal of ['NOD90', 'NOD91', 'NOD92', 'NOD93', '2147483647', '20', 'ticketTypeId', 'isPurchaser']) assert.ok(b.includes(literal));
  assert.match(b, /COUNT\(DISTINCT/);
  assert.match(b, /jsonb_array_length\(p_request->'holders'\) <> v_quantity/);
  const text = body('nod_checkout_private.checked_text');
  assert.match(text, /jsonb_typeof/);
  assert.match(text, /\[:cntrl:\]/);
  for (const limit of [128,254,32,1000]) assert.ok(b.includes(String(limit)));
});
test('replay is locked, payload bound, time limited and never reserves again', () => {
  const b = body('public.create_checkout_draft');
  ordered(b, 'pg_advisory_xact_lock', 'FROM nod_checkout_private.draft_keys', 'NOD92', 'NOD93', 'RETURN nod_checkout_private.draft_result', 'INSERT INTO public.orders');
  assert.match(b, /hashtextextended\(p_scope_hash \|\| p_key_hash, 0\)/);
  const result = body('nod_checkout_private.draft_result');
  for (const key of ['success','orderId','orderNumber','subtotalCents','totalCents','status','reservationState','reservationExpiresAt','replayed']) assert.ok(result.includes(`'${key}'`));
  assert.match(result, /clock_timestamp/);
  assert.match(result, /'expired'/);
});
test('all fulfillment/cancellation lock event then sorted categories then order and use fresh clock', () => {
  const b = body('nod_checkout_private.lock_order');
  ordered(b, 'FROM public.events', 'FOR UPDATE', 'FROM public.ticket_types', 'ORDER BY tt.id', 'FOR UPDATE', 'FROM public.orders AS o', 'FOR UPDATE');
  const gate = body('nod_checkout_private.payment_gate');
  ordered(gate, 'lock_order', 'clock_timestamp', 'mollie_payment_id', 'INSERT INTO public.payments', "inventory_state = 'payment_review'");
  const cancel = body('public.cancel_checkout_draft');
  ordered(cancel, 'lock_order', "status <> 'pending'", "inventory_state = 'released'");
});
test('capacity counts items only: committed despite refund, active holds, own hold excluded', () => {
  const b = body('nod_checkout_private.capacity_fits');
  assert.match(b, /SUM\(oi.quantity\)/);
  assert.match(b, /o.id IS DISTINCT FROM p_exclude/);
  assert.match(b, /inventory_state = 'committed'/);
  assert.match(b, /inventory_state = 'reserved' AND o.expires_at > p_at/);
  assert.match(b, /e.capacity/);
  assert.match(b, /tt.quantity_available/);
  assert.doesNotMatch(b, /public.tickets|o.status|quantity_available\s*-/);
  assert.match(sql, /UNIQUE \(order_id, ticket_type_id\)/);
  assert.match(sql, /FOREIGN KEY \(order_item_id, order_id\)/);
});
test('both exact legacy RPC shapes survive, gate runs before email/outbox, no recursion', () => {
  for (const name of ['fulfill_paid_order','fulfill_paid_order_with_email']) {
    const b = body(`public.${name}`);
    ordered(b, 'payment_gate', 'THEN RETURN;', `nod_checkout_private.legacy_${name}`);
    assert.match(b, /inventory_state = 'committed'/);
    assert.match(b, /'refunded'/);
    assert.match(sql, new RegExp(`ALTER FUNCTION public\\.${name}\\([\\s\\S]*?SET SCHEMA nod_checkout_private`));
  }
  assert.equal((sql.match(/RETURNS TABLE\(ticket_id uuid, ticket_number bigint, event_id uuid, holder_id uuid, holder_email text, dietary_requirements text, status public.ticket_status, order_holder_id uuid, newly_created boolean, claim_token_expires_at timestamptz\)/g) || []).length, 2);
  assert.match(sql, /REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role/);
});
test('accepted but unavailable payment is durable zero rows; collision checked first; no secrets in review', () => {
  const b = body('nod_checkout_private.payment_gate');
  ordered(b, 'pg_advisory_xact_lock', 'FROM public.payments', 'NOD90', 'INSERT INTO public.payments', "status = 'paid'", 'RETURN false;');
  assert.match(b, /ON CONFLICT \(provider_payment_id\) DO UPDATE/);
  assert.match(b, /public.payments.order_id = EXCLUDED.order_id/);
  assert.match(b, /public.payments.provider = EXCLUDED.provider/);
  assert.match(b, /inventory_state = 'payment_review' THEN RETURN false/);
  const review = b.slice(b.indexOf('inventory_review ='));
  assert.doesNotMatch(review, /p_claims|p_payment_metadata|p_encrypted_payload|tokenHash/);
  assert.doesNotMatch(b, /EXCEPTION WHEN|COMMIT|ROLLBACK/);
});
test('repeatable-read snapshots and browser writer-policy drift fail closed', () => {
  for (const name of ['public.create_checkout_draft','nod_checkout_private.lock_order']) {
    assert.match(body(name), /current_setting\('transaction_isolation'\) <> 'read committed'/);
  }
  assert.match(sql, /pg_catalog\.pg_policy/);
  assert.match(sql, /Browser write policy drift/);
  assert.match(sql, /NOT c.relrowsecurity/);
});
test('cancellation marker survives released state and prevents late auto fulfillment', () => {
  const cancel = body('public.cancel_checkout_draft');
  assert.match(cancel, /'reason','cancelled'/);
  const gate = body('nod_checkout_private.payment_gate');
  ordered(gate, "inventory_review->>'reason' = 'cancelled'", "v_reason := 'order_not_fulfillable'", 'INSERT INTO public.payments');
});
test('source fingerprints and preserved signatures are tied to the historical catalog', () => {
  // Pinned from the complete schema-only historical catalog. Do not depend on
  // an untracked sibling audit directory existing in a future checkout/CI run.
  const args = 'p_order_id uuid, p_provider text, p_provider_payment_id text, p_method text, p_amount_cents integer, p_provider_fee_cents integer, p_customer_fee_cents integer, p_payment_metadata jsonb, p_paid_at timestamp with time zone, p_claims jsonb';
  const historical = [
    { name:'fulfill_paid_order', args, digest:'7956d89b93df5da9daa7f7160ddc4581' },
    { name:'fulfill_paid_order_with_email', args:args + ', p_encrypted_payload text, p_encryption_key_version integer', digest:'a048543b7248d6f812b20c004e2945da' },
  ];
  for (const row of historical) {
    const name = row.name;
    assert.ok(sql.includes(`'${row.digest}'`), 'fingerprint must match the reviewed historical source');
    const definition = sql.match(new RegExp(`CREATE FUNCTION public\\.${name}\\(([\\s\\S]*?)\\)\\nRETURNS TABLE`))?.[1];
    assert.ok(definition);
    assert.equal(definition.replaceAll(/\s+/g,'').replaceAll('timestamptz','timestampwithtimezone'), row.args.replaceAll(/\s+/g,''));
  }
});
test('committed inventory cannot fall through into a releasing review transition', () => {
  const gate = body('nod_checkout_private.payment_gate');
  assert.match(gate, /IF v_order\.inventory_state = 'committed' THEN[\s\S]*?IN \('paid','refunded'\) THEN RETURN true; END IF;[\s\S]*?RAISE EXCEPTION[\s\S]*?END IF;/);
  ordered(gate, 'FROM public.payments', 'v_at := pg_catalog.clock_timestamp();', "IF v_order.inventory_state = 'payment_review'");
});
test('adversarial mutations cannot remove committed, expiry or own-hold counting guards', () => {
  const capacity = body('nod_checkout_private.capacity_fits');
  const required = ["o.inventory_state = 'committed'", "o.inventory_state = 'reserved' AND o.expires_at > p_at", 'o.id IS DISTINCT FROM p_exclude'];
  const verify = text => { for (const term of required) assert.ok(text.includes(term), term); };
  verify(capacity);
  for (const term of required) assert.throws(() => verify(capacity.replaceAll(term,'true')));
  const reviewGate = body('nod_checkout_private.payment_gate');
  const verifyReview = text => ordered(text, 'lock_order', 'mollie_payment_id', 'INSERT INTO public.payments', "inventory_state = 'payment_review'", 'RETURN false;');
  verifyReview(reviewGate);
  for (const term of ['lock_order','mollie_payment_id','INSERT INTO public.payments',"inventory_state = 'payment_review'",'RETURN false;']) {
    assert.throws(() => verifyReview(reviewGate.replaceAll(term,'MUTATED')));
  }
});
test('runtime functions never swallow errors or commit and lifecycle doc names verification gaps', () => {
  for (const match of sql.matchAll(/AS \$fn\$([\s\S]*?)\$fn\$;/g)) {
    const executable = match[1].replaceAll(/--[^\n]*/g,'');
    assert.doesNotMatch(executable, /\b(?:COMMIT|ROLLBACK)\b|EXCEPTION\s+WHEN/i);
  }
  const doc = readFileSync(new URL('../docs/atomic-checkout-sql.txt',import.meta.url),'utf8');
  for (const term of ['UNVERIFIED','READ COMMITTED','FEATURE DISABLE','A04','128 KiB','ZERO TABLE ROWS','24 hours','context TTL plus retention']) assert.ok(doc.includes(term), term);
  assert.match(doc, /PostgreSQL 17 compilation/);
  assert.match(doc, /Sequence gaps|Sequence allocations/);
  assert.match(doc, /never.*restor|restoring|restoration/i);
});
test('duration contract matches the server and legacy orphan tickets cannot bypass reconciliation', () => {
  const draft=body('public.create_checkout_draft');
  assert.match(draft,/p_reservation_seconds NOT BETWEEN 60 AND 1800/);
  assert.match(draft,/NOT pg_catalog\.isfinite\(v_event_row\.starts_at\)/);
  const reconcile=sql.slice(sql.indexOf('DO $reconcile$'),sql.indexOf('CREATE SCHEMA'));
  assert.match(reconcile,/t\.order_item_id IS NULL/);
  assert.match(reconcile,/t\.order_holder_id IS NULL/);
});

test('migration rejects browser roles that bypass row security',()=>{
 assert.match(sql,/pg_catalog\.pg_roles/);
 assert.match(sql,/rolbypassrls/);
 assert.match(sql,/rolsuper/);
});

test('definer search paths, trusted owner, no browser authority or private service access', () => {
  assert.match(sql, /current_user <> 'postgres'/);
  assert.match(sql, /CREATE SCHEMA nod_checkout_private AUTHORIZATION postgres/);
  for (const match of sql.matchAll(/CREATE FUNCTION ([\s\S]*?)AS \$fn\$/g)) {
    assert.match(match[1], /SECURITY DEFINER/);
    assert.match(match[1], /SET search_path = ''/);
  }
  assert.match(sql, /REVOKE ALL ON SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql, /has_function_privilege/);
  assert.doesNotMatch(sql, /GRANT .* TO (?:anon|authenticated)|DISABLE ROW LEVEL SECURITY|CREATE POLICY/i);
});
