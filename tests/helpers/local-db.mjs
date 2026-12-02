// Disposable local PostgreSQL harness (LOCAL ONLY). Each call creates a fresh scratch
// database, loads the reconstructed hosted baseline, applies repository migrations in
// order with the reviewer attestations they require, and returns a pg Pool.
// Opt-in: NOD_ALLOW_LOCAL_DB_TESTS=1 and NOD_LOCAL_DB_URL=postgres://...@127.0.0.1:<port>/postgres
// Hosts other than literal loopback are refused. Never point this at hosted Supabase.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const MIGRATIONS_DIR = path.join(root, 'supabase/migrations');
export const BASELINE = path.join(root, 'tests/sql/local/00-reconstructed-hosted-baseline.sql');

export function localDbConfig(env = process.env) {
  if (env.NOD_ALLOW_LOCAL_DB_TESTS !== '1' || !env.NOD_LOCAL_DB_URL) return null;
  const url = new URL(env.NOD_LOCAL_DB_URL);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw new Error('Local DB URL must be postgres://');
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) throw new Error('Local DB tests refuse non-loopback hosts');
  return url;
}
export const skipReason = () => localDbConfig() ? false : 'set NOD_ALLOW_LOCAL_DB_TESTS=1 and NOD_LOCAL_DB_URL (loopback) to run real PostgreSQL tests';

export function migrationFiles() {
  return fs.readdirSync(MIGRATIONS_DIR).filter(f => /^\d{14}_.+\.sql$/.test(f)).sort();
}

async function pg() { return (await import('pg')).default; }

export async function createScratchDatabase({ upTo = null } = {}) {
  const base = localDbConfig();
  if (!base) throw new Error('local DB not configured');
  const { Client, Pool } = await pg();
  const name = `nod_scratch_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8'`);
  await admin.query(`ALTER DATABASE ${name} SET nod.test_environment = 'synthetic-local'`);
  await admin.end();
  const url = new URL(base.toString()); url.pathname = `/${name}`;
  const setup = new Client({ connectionString: url.toString() });
  await setup.connect();
  try { await setup.query(fs.readFileSync(BASELINE, 'utf8')); }
  catch (error) { await setup.end(); error.message = `baseline: ${error.message}`; throw error; }
  // Reviewer attestations required by the proposed migrations; locally these are
  // asserted by the harness because the scratch database is empty and quiesced.
  await setup.query(`SET nod.checkout_capacity_semantics = 'quantity_available_is_total';
    SET nod.checkout_legacy_reconciled = 'attested'; SET nod.checkout_writers_quiesced = 'attested';
    SET nod.admin_legacy_attested = 'reviewed_nonrepairing_v1'; SET nod.admin_writers_quiesced = 'attested';`);
  const applied = [];
  for (const file of migrationFiles()) {
    const version = file.slice(0, 14);
    if (upTo && version > upTo) break;
    if (file.includes('event_administration')) {
      // Local substitute for the independently reviewed source manifest: fingerprint of
      // the A04/A09 functions as they exist in this scratch database.
      await setup.query(`SET search_path = ''`);
      const { rows } = await setup.query(`SELECT pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,
        pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_functiondef(p.oid),pg_catalog.chr(13),''))) AS m
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='nod_checkout_private' OR (n.nspname='public' AND p.proname IN
        ('claim_ticket_for_user','link_my_profile_to_person','create_checkout_draft','cancel_checkout_draft',
         'fulfill_paid_order','fulfill_paid_order_with_email','handle_new_user','set_updated_at'))`);
      await setup.query(`RESET search_path`);
      await setup.query(`SELECT pg_catalog.set_config('nod.admin_source_manifest', $1, false)`, [JSON.stringify(rows[0].m)]);
    }
    try {
      await setup.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    } catch (error) {
      await setup.query('ROLLBACK').catch(() => {});
      await setup.end();
      error.message = `${file}: ${error.message}`;
      error.scratchDatabase = name;
      throw error;
    }
    await setup.query('INSERT INTO supabase_migrations.schema_migrations(version, name) VALUES ($1, $2)', [version, file]);
    applied.push(file);
  }
  await setup.end();
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  return {
    name, url: url.toString(), pool, applied,
    async drop() {
      await pool.end();
      const c = new Client({ connectionString: base.toString() }); await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.end();
    },
  };
}

// Run fn inside a transaction acting as a Supabase browser/service role.
export async function asRole(pool, role, sub, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true)`, [sub ?? '', role]);
    await client.query(`SET LOCAL ROLE ${role === 'postgres' ? 'postgres' : role}`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
