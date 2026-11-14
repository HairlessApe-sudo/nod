import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = new URL('../scripts/run-local-ownership-tests.mjs', import.meta.url);

async function planFactory() {
  assert.ok(fs.existsSync(script), 'Local-only ownership test runner has not been implemented');
  return (await import(script.href)).createLocalTestPlan;
}

test('local runner constructs only a loopback connection and discards hosted credentials', async () => {
  const createLocalTestPlan = await planFactory();
  const plan = createLocalTestPlan({
    PATH: process.env.PATH, PGHOST: 'hosted.example.invalid', PGPORT: '6543',
    PGSERVICE: 'production', PGSERVICEFILE: '/never-read', PGOPTIONS: '-c nod.test_environment=synthetic-local',
    DATABASE_URL: 'never-load-a-hosted-dsn', SUPABASE_SECRET_KEY: 'synthetic-hosted-secret',
  });
  assert.ok(plan.args.includes('--host=127.0.0.1'));
  assert.ok(plan.args.includes('--port=54322'));
  assert.ok(plan.args.includes('--dbname=postgres'));
  assert.ok(plan.args.includes('--no-psqlrc'));
  assert.ok(plan.args.includes('--no-password'));
  for (const name of ['PGHOST', 'PGPORT', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'DATABASE_URL', 'SUPABASE_SECRET_KEY']) {
    assert.equal(name in plan.env, false);
  }
  assert.ok(plan.env.PGPASSFILE);
  assert.equal(plan.env.PGPASSWORD, 'postgres'); // Synthetic local Supabase default, not a hosted credential.
});

for (const host of ['localhost', 'db.example.invalid', '127.0.0.1,db.example.invalid', '/socket/path']) {
  test(`local runner rejects nonliteral-loopback host ${host}`, async () => {
    const createLocalTestPlan = await planFactory();
    assert.throws(() => createLocalTestPlan({ NOD_LOCAL_TEST_HOST: host }), /literal loopback/);
  });
}

for (const port of ['0', '65536', '54322,6543', '54322 --host=remote']) {
  test(`local runner rejects invalid port ${port}`, async () => {
    const createLocalTestPlan = await planFactory();
    assert.throws(() => createLocalTestPlan({ NOD_LOCAL_TEST_PORT: port }), /Invalid local test port/);
  });
}

test('local runner check mode does not invoke even an unavailable psql executable', async () => {
  await planFactory();
  const result = spawnSync(process.execPath, [fileURLToPath(script), '--check'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, NOD_LOCAL_TEST_PSQL: '/fixture/does-not-exist' },
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No database connection/);
});

test('local runner refuses execution without separate local database test approval', async () => {
  await planFactory();
  const result = spawnSync(process.execPath, [fileURLToPath(script), '--run'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, NOD_LOCAL_TEST_PSQL: '/fixture/does-not-exist' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NOD_ALLOW_LOCAL_DB_TESTS/);
});
