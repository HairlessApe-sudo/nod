import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const migrationPath = path.join(
  __dirname,
  '../supabase/migrations/20261113141232_secure_participant_ownership.sql'
);

function migrationSql() {
  assert.ok(fs.existsSync(migrationPath), 'Ownership-hardening migration has not been implemented');
  return fs.readFileSync(migrationPath, 'utf8').replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
}

test('migration removes browser table privileges and explicitly allows ordinary profile fields', () => {
  const sql = migrationSql();
  assert.match(sql, /REVOKE ALL(?: PRIVILEGES)? ON (?:TABLE )?public\.profiles FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /REVOKE ALL\s*\(id, full_name, phone, active, created_at, updated_at, person_id\) ON (?:TABLE )?public\.profiles FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /GRANT SELECT ON (?:TABLE )?public\.profiles TO authenticated;/i);
  assert.match(sql, /GRANT UPDATE\s*\(full_name, phone\) ON (?:TABLE )?public\.profiles TO authenticated;/i);
  assert.doesNotMatch(sql, /GRANT UPDATE ON (?:TABLE )?public\.profiles TO (?:PUBLIC|anon|authenticated)/i);
});

test('migration retires arbitrary linkage and guards ownership changes without a definer function', () => {
  const sql = migrationSql();
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.link_my_profile_to_person\(uuid\) FROM PUBLIC, anon, authenticated, service_role;/i);
  assert.match(sql, /FUNCTION public\.guard_profile_person_ownership\(\)[\s\S]*?RETURNS trigger[\s\S]*?SECURITY INVOKER/i);
  assert.match(sql, /AFTER INSERT OR UPDATE ON public\.profiles/i);
  assert.match(sql, /NEW\.person_id IS DISTINCT FROM OLD\.person_id/i);
  assert.match(sql, /CURRENT_USER NOT IN \('service_role', 'postgres', 'supabase_admin'\)/i);
  assert.doesNotMatch(sql, /SECURITY DEFINER/i);
  assert.doesNotMatch(sql, /DISABLE ROW LEVEL SECURITY|DROP POLICY|DELETE FROM|TRUNCATE/i);
});

test('claim operation is service-only and locks profile before ticket before conditional consumption', () => {
  const sql = migrationSql();
  assert.match(sql, /FUNCTION public\.claim_ticket_for_user\(p_user_id uuid, p_token_hash text\) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.claim_ticket_for_user\(uuid, text\) FROM PUBLIC, anon, authenticated;/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.claim_ticket_for_user\(uuid, text\) TO service_role;/i);
  assert.match(sql, /FROM public\.profiles AS p WHERE p\.id = p_user_id FOR UPDATE/i);
  assert.match(sql, /FROM public\.tickets AS t WHERE t\.claim_token_hash = p_token_hash FOR UPDATE/i);
  const profileLock = sql.indexOf('FROM public.profiles AS p WHERE p.id = p_user_id FOR UPDATE');
  const ticketLock = sql.indexOf('FROM public.tickets AS t WHERE t.claim_token_hash = p_token_hash FOR UPDATE');
  assert.ok(profileLock >= 0 && profileLock < ticketLock);
  assert.match(sql, /v_profile\.person_id IS NOT NULL AND v_profile\.person_id IS DISTINCT FROM v_ticket\.holder_id/i);
  assert.match(sql, /SET person_id = v_ticket\.holder_id/i);
  assert.match(sql, /AND t\.claim_token_hash = p_token_hash AND t\.claimed_at IS NULL/i);
  assert.match(sql, /claim_token_expires_at > pg_catalog\.clock_timestamp\(\)/i);
  assert.match(sql, /GET DIAGNOSTICS v_consumed = ROW_COUNT/i);
  assert.match(sql, /IF v_consumed <> 1 THEN RAISE EXCEPTION/i);
  assert.doesNotMatch(sql, /EXCEPTION WHEN OTHERS|SECURITY DEFINER/i);
});

test('ownership guard preserves unchanged links and null-link registration, without trusting JWT settings', () => {
  const sql = migrationSql();
  assert.match(sql, /TG_OP = 'INSERT' THEN IF NEW\.person_id IS NULL THEN RETURN NEW;/i);
  assert.match(sql, /ELSIF NOT \(NEW\.person_id IS DISTINCT FROM OLD\.person_id\) THEN RETURN NEW;/i);
  assert.match(sql, /RAISE EXCEPTION USING ERRCODE = '42501'/i);
  assert.doesNotMatch(sql, /current_setting\(|request\.jwt|auth\.jwt\(/i);
});

test('migration leaves existing links, signup, history and RLS definitions untouched', () => {
  const sql = migrationSql();
  const ddlOnly = sql.replace(/\$([A-Za-z_][A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, '');
  assert.doesNotMatch(ddlOnly, /\b(?:UPDATE|INSERT INTO|DELETE FROM|TRUNCATE)\s+public\./i);
  assert.doesNotMatch(sql, /(?:ALTER|DROP|CREATE) POLICY|DISABLE ROW LEVEL SECURITY|handle_new_user|event_history|DROP INDEX/i);
  assert.match(sql, /BEGIN;/i);
  assert.match(sql, /COMMIT;\s*$/i);
});

test('migration fails closed if an inherited grant or missing ownership uniqueness defeats the boundary', () => {
  const sql = migrationSql();
  assert.match(sql, /pg_catalog\.has_column_privilege\(v_role, 'public\.profiles', v_column, 'UPDATE'\)/i);
  assert.match(sql, /pg_catalog\.has_any_column_privilege\(v_role, 'public\.profiles', 'INSERT'\)/i);
  assert.match(sql, /pg_catalog\.pg_has_role\(v_role, v_trusted_role, 'MEMBER'\)/i);
  assert.match(sql, /pg_catalog\.has_function_privilege\(v_role, 'public\.claim_ticket_for_user\(uuid,text\)', 'EXECUTE'\)/i);
  assert.match(sql, /pg_catalog\.has_function_privilege\(v_role, 'public\.link_my_profile_to_person\(uuid\)', 'EXECUTE'\)/i);
  assert.match(sql, /i\.indisunique AND i\.indisvalid AND i\.indimmediate/i);
  assert.match(sql, /profiles_person_id_unique/i);
  assert.match(sql, /Ownership uniqueness precondition failed/i);
});

test('isolated SQL regression suite requires explicit approval and rolls back its synthetic fixtures', () => {
  const sql = fs.readFileSync(path.join(__dirname, 'sql/participant-ownership.isolated.sql'), 'utf8');
  assert.match(sql, /\\if :\{\?nod_isolated_test_approved\}/);
  assert.match(sql, /APPROVED_ISOLATED_TEST_ONLY/);
  assert.match(sql, /\\quit 3/);
  assert.match(sql, /ROLLBACK;/);
  assert.doesNotMatch(sql, /\\connect|fulfill_paid_order|ticket_email|resend|mollie/i);
  assert.match(sql, /current_setting\('nod\.test_environment', true\)/);
  assert.match(sql, /synthetic-local/);
  assert.ok(sql.indexOf("current_setting('nod.test_environment', true)") < sql.indexOf('BEGIN;'));
});

test('migration requires unique token hashes and browser roles without RLS bypass', () => {
  const sql = migrationSql();
  assert.match(sql, /tickets_claim_token_hash_unique/);
  assert.match(sql, /a\.attname = 'claim_token_hash'/);
  assert.match(sql, /Token uniqueness precondition failed/);
  assert.match(sql, /pg_catalog\.pg_roles/);
  assert.match(sql, /r\.rolsuper OR r\.rolbypassrls/);
});
