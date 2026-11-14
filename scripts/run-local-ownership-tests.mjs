import { spawnSync } from 'node:child_process';
import { devNull } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Preparation only: no dotenv imports, Supabase API calls, migration application,
// container startup or database connection in --check mode or on module import.
export function createLocalTestPlan(input = process.env) {
  const host = input.NOD_LOCAL_TEST_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host)) {
    throw new Error('Local database host must be a literal loopback address.');
  }
  const port = input.NOD_LOCAL_TEST_PORT ?? '54322';
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Invalid local test port.');
  }
  const env = {};
  for (const name of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'SystemRoot', 'SYSTEMROOT']) {
    if (input[name]) env[name] = input[name];
  }
  // Ignore every inherited PG/service/DSN/production key and password file.
  env.PGPASSFILE = devNull;
  env.PGPASSWORD = input.NOD_LOCAL_TEST_PASSWORD ?? 'postgres';
  env.PGSSLMODE = 'disable'; // Loopback-only disposable local database, never hosted.
  env.PGCONNECT_TIMEOUT = '3';
  return {
    command: input.NOD_LOCAL_TEST_PSQL ?? 'psql',
    args: [
      `--host=${host}`, `--port=${port}`, '--username=postgres', '--dbname=postgres',
      '--no-psqlrc', '--no-password', '--set=ON_ERROR_STOP=1',
      '--set=nod_isolated_test_approved=APPROVED_ISOLATED_TEST_ONLY',
      `--file=${fileURLToPath(new URL('../tests/sql/participant-ownership.isolated.sql', import.meta.url))}`,
    ],
    env,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && !['--check', '--run'].includes(args[0]))) {
    throw new Error('Use --check (default) or --run after separately approved local setup.');
  }
  const plan = createLocalTestPlan();
  if (args[0] !== '--run') {
    console.log('Local-only test plan validated. No database connection or process startup performed.');
    return;
  }
  if (process.env.NOD_ALLOW_LOCAL_DB_TESTS !== '1') {
    throw new Error('Separate local test approval is required: NOD_ALLOW_LOCAL_DB_TESTS must be 1.');
  }
  // SQL independently checks a pre-established synthetic-local database marker
  // before creating fixtures. Never mark a tunnel or hosted database as local.
  const result = spawnSync(plan.command, plan.args, { env: plan.env, stdio: 'inherit', shell: false });
  if (result.error) throw new Error('Could not execute the approved local psql client.');
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
