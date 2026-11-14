import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('development baseline provides repeatable tests, typechecking and a no-connection local preflight', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.test, 'node --test');
  assert.equal(pkg.scripts.typecheck, 'tsc --noEmit --incremental false');
  assert.equal(pkg.scripts['test:local:check'], 'node scripts/run-local-ownership-tests.mjs --check');
});

test('Git index contains no environment files, private keys, database files or backup archives', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const sensitive = tracked.filter(p => /(^|\/)\.env(?:\.|$)|\.(?:agekey|pem|p12|dump|backup|db)$|\.tar\.age$/i.test(p));
  assert.deepEqual(sensitive, []);
  const ignored = execFileSync('git', ['check-ignore', '.env.local', '.next', 'node_modules'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(ignored, ['.env.local', '.next', 'node_modules']);
});
