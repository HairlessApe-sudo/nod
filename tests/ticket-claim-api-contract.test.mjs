import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

function fixture(error = null) {
  const calls = [];
  const admin = {
    auth: { getUser: async () => ({ data: { user: { id: 'synthetic-verified-actor' } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { error, data: error ? null : { success: true, ticket: {
        id: 'synthetic-private-ticket', ticket_number: 12, claim_token_hash: 'synthetic-private-hash',
        event: { id: 'synthetic-private-event', name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
        player: { id: 'synthetic-private-person', first_name: 'Fixture', last_name: 'Participant', email: 'private@example.invalid' },
      } } };
    },
    from: () => { throw new Error('Claim API must use the one authorized RPC only'); },
  };
  const loaded = loadTsModule('app/api/tickets/claim/route.ts', {
    crypto, '@/lib/supabase-admin': { supabaseAdmin: admin },
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  });
  return { POST: loaded.module.POST, calls, logs: loaded.logs };
}

function request() {
  return new Request('https://fixture.example.invalid/api/tickets/claim', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic-session', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'synthetic_claim_fixture' }),
  });
}

test('claim API returns only the shared display contract and disables response caching', async () => {
  const { POST, calls } = fixture();
  const response = await POST(request());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data, { success: true, ticket: {
    ticket_number: 12, event: { name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
    player: { first_name: 'Fixture', last_name: 'Participant' },
  } });
  assert.equal(JSON.stringify(data).includes('private'), false);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls.length, 1);
});

test('cleared/unknown hashes are invalid-or-used, not a fabricated other-user ownership result', async () => {
  const { POST, logs } = fixture({ code: 'NOD01', message: 'synthetic private person detail' });
  const response = await POST(request());
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'INVALID_OR_USED');
  assert.equal(JSON.stringify(logs).includes('private person'), false);
});
