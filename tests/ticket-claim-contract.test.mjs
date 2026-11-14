import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const file = new URL('../lib/ticket-claim-contract.ts', import.meta.url);
export const RPC_FIXTURE = {
  success: true,
  ticket: {
    id: 'synthetic-private-ticket-id', ticket_number: 12,
    claim_token_hash: 'synthetic-private-hash', claimed_by: 'synthetic-private-account',
    event: { id: 'synthetic-private-event', name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
    player: { id: 'synthetic-private-participant', first_name: 'Fixture', last_name: 'Participant', email: 'private@example.invalid' },
  },
};

function contract() {
  assert.ok(fs.existsSync(file), 'Shared claim contract has not been implemented');
  return loadTsModule('lib/ticket-claim-contract.ts').module;
}

test('shared claim success contract projects only public display fields from the real nested RPC shape', () => {
  const api = contract();
  const result = api.normalizeClaimSuccess(RPC_FIXTURE);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    ticket: { ticket_number: 12,
      event: { name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
      player: { first_name: 'Fixture', last_name: 'Participant' },
    },
  });
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('shared claim contract rejects incomplete or impossible success payloads', () => {
  const api = contract();
  for (const value of [null, {}, [], { success: false }, { success: true, ticket: {} },
    { ...RPC_FIXTURE, ticket: { ...RPC_FIXTURE.ticket, ticket_number: Number.MAX_SAFE_INTEGER + 1 } },
    { ...RPC_FIXTURE, ticket: { ...RPC_FIXTURE.ticket, event: null } },
    { ...RPC_FIXTURE, ticket: { ...RPC_FIXTURE.ticket, player: { first_name: 7, last_name: 'Fixture' } } },
  ]) assert.equal(api.normalizeClaimSuccess(value), null);
});

test('shared claim failures use allowlisted codes and never echo provider text', () => {
  const api = contract();
  const error = api.parseClaimResponse({ success: false, code: 'EXPIRED', error: 'synthetic private database detail' });
  assert.equal(error.code, 'EXPIRED');
  assert.equal(error.error.includes('private'), false);
  assert.equal(api.parseClaimResponse({ success: false, code: 'toString', error: 'bad' }), null);
});

test('claim-token query parsing rejects duplicates and non-token URL syntax', () => {
  const api = contract();
  assert.equal(api.parseClaimTokenQuery(new URLSearchParams('token=synthetic_claim_token')), 'synthetic_claim_token');
  for (const query of ['', 'token=', 'token=one&token=two', 'token=%2F%2Fevil.invalid', 'token=%0A']) {
    assert.equal(api.parseClaimTokenQuery(new URLSearchParams(query)), null);
  }
});
