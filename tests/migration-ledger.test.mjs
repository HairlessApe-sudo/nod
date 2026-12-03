import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import crypto from 'node:crypto';

const dir = new URL('../supabase/migrations/', import.meta.url);
const ledger = JSON.parse(fs.readFileSync(new URL('../supabase/migration-ledger.json', import.meta.url), 'utf8'));

test('every migration file is recorded in the ledger, in order', () => {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  assert.deepEqual(ledger.migrations.map(m => m.file), files);
});

test('applied migrations are never edited: file checksums match the ledger', () => {
  for (const m of ledger.migrations) {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(new URL(m.file, dir))).digest('hex');
    assert.equal(sha, m.sha256, `${m.file} changed (status ${m.status}). Applied migrations must not be edited; add a new migration.`);
  }
});

test('applied entries carry their hosted Supabase version; nothing pending precedes an applied migration', () => {
  let seenPending = false;
  for (const m of ledger.migrations) {
    assert.ok(['applied', 'pending'].includes(m.status), m.file);
    if (m.status === 'applied') {
      assert.ok(!seenPending, `${m.file} is applied after a pending migration`);
      assert.match(m.hostedVersion, /^\d{14}$/); assert.match(m.appliedOn, /^\d{4}-\d{2}-\d{2}$/);
    } else { seenPending = true; assert.equal(m.hostedVersion, null); }
  }
});
