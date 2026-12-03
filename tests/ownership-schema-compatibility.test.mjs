import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/ownership-schema-baseline.json', import.meta.url), 'utf8'));
const migration = fs.readFileSync(new URL('../supabase/migrations/20261113141232_secure_participant_ownership.sql', import.meta.url), 'utf8');

test('schema snapshot: every profile/ticket row-field reference exists in captured hosted metadata', () => {
  for (const [variable, table] of [['v_profile', 'profiles'], ['v_ticket', 'tickets'], ['NEW', 'profiles'], ['OLD', 'profiles']]) {
    const references = [...migration.matchAll(new RegExp(`\\b${variable}\\.([a-z_]+)`, 'g'))].map(m => m[1]);
    assert.ok(references.length > 0);
    for (const field of references) assert.ok(baseline.columns[table].includes(field), `${table}.${field} is absent from captured schema`);
  }
  const revoked = migration.match(/REVOKE ALL \(([^)]+)\)\s+ON TABLE public\.profiles/i)[1].split(',').map(s => s.trim());
  assert.deepEqual(revoked, baseline.columns.profiles);
  for (const [table, fields] of [
    ['events', ['id', 'name', 'starts_at', 'ends_at']],
    ['people', ['id', 'first_name', 'last_name', 'email']],
  ]) for (const field of fields) assert.ok(baseline.columns[table].includes(field));
});

test('schema snapshot: both required unique indexes exist with the intended non-null predicate', () => {
  for (const [table, name, column] of [
    ['profiles', 'profiles_person_id_unique', 'person_id'],
    ['tickets', 'tickets_claim_token_hash_unique', 'claim_token_hash'],
  ]) {
    const index = baseline.unique_indexes.find(i => i.table === table && i.name === name);
    assert.ok(index);
    assert.ok(index.definition.startsWith('CREATE UNIQUE INDEX'));
    assert.ok(index.definition.includes(`(${column}) WHERE (${column} IS NOT NULL)`));
    assert.ok(migration.includes(`pg_catalog.to_regclass('public.${name}')`));
  }
});

test('schema snapshot: existing signup is trusted, ignores metadata ownership and is not replaced', () => {
  assert.equal(baseline.signup.owner, 'postgres');
  assert.equal(baseline.signup.security_definer, true);
  const columns = baseline.signup.definition.match(/insert into public\.profiles\s*\(([^)]+)\)/i)[1].split(',').map(s => s.trim());
  assert.deepEqual(columns, ['id', 'full_name', 'phone']);
  assert.doesNotMatch(baseline.signup.definition, /raw_user_meta_data\s*->>\s*'person_id'/i);
  assert.doesNotMatch(migration, /FUNCTION public\.handle_new_user/i);
});

test('schema snapshot: self-row policies and invoker-security history continue to use the protected pointer', () => {
  const update = baseline.policies.find(p => p.table === 'profiles' && p.command === 'UPDATE');
  assert.equal(update.using, '(id = auth.uid())');
  assert.equal(update.with_check, '(id = auth.uid())');
  for (const table of ['people', 'tickets']) {
    const policy = baseline.policies.find(p => p.table === table && p.command === 'SELECT');
    assert.deepEqual(policy.roles, ['authenticated']);
    assert.match(policy.using, /profiles\.person_id/);
    assert.match(policy.using, /profiles\.id = auth\.uid\(\)/);
  }
  assert.ok(baseline.history_view.options.includes('security_invoker=true'));
  const account = fs.readFileSync(new URL('../app/account/page.tsx', import.meta.url), 'utf8');
  // NOD-20: My NOD reads tickets only through the participant ticket API (ownership decided in SQL);
  // the page itself never queries participant tables directly.
  assert.doesNotMatch(account, /\.from\("(?:people|tickets|orders|order_holders)"\)/);
  assert.ok(account.includes('TicketPortal'));
  assert.doesNotMatch(migration, /(?:ALTER|DROP|CREATE) POLICY|ALTER VIEW|DISABLE ROW LEVEL SECURITY/i);
});
