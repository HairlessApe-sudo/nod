import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';
import { publicClient, EVENT, TICKET, NOW } from './helpers/public-event-fixtures.mjs';

function service(fixture) {
  assert.ok(fs.existsSync(new URL('../lib/public-events.ts', import.meta.url)), 'Public visitor event service has not been implemented');
  return loadTsModule('lib/public-events.ts', { '@/lib/supabase': { supabase: fixture.client } });
}

test('visitor discovery returns upcoming public events in order and completed events as past', async () => {
  const fixture = publicClient({ error: null, data: [
    { ...EVENT, id: 'later', slug: 'later', starts_at: '2030-03-01T10:00:00Z' },
    { ...EVENT, id: 'draft', slug: 'draft', status: 'draft' },
    { ...EVENT, id: 'done', slug: 'done', status: 'completed' },
    { ...EVENT, id: 'past', slug: 'past', starts_at: '2029-12-01T10:00:00Z' },
    EVENT,
  ] }, { error: null, data: [
    { ...EVENT, id: 'old', slug: 'old', status: 'completed', starts_at: '2029-06-01T10:00:00Z' },
    { ...EVENT, id: 'recent', slug: 'recent', status: 'completed', starts_at: '2029-11-01T10:00:00Z' },
    { ...EVENT, id: 'leak-draft', slug: 'leak-draft', status: 'draft', starts_at: '2029-11-02T10:00:00Z' },
    { ...EVENT, id: 'leak-published', slug: 'leak-published', starts_at: '2029-11-03T10:00:00Z' },
  ] });
  const { module } = service(fixture);
  const result = await module.loadPublicEvents(NOW);
  assert.equal(result.status, 'success');
  assert.deepEqual(Array.from(result.events, e => e.slug), ['synthetic-event', 'later']);
  // Owner decision: completed events stay publicly listed (labelled), newest first; drafts never.
  assert.deepEqual(Array.from(result.past, e => e.slug), ['recent', 'old']);
  assert.ok(result.past.every(e => e.status === 'completed'));
  assert.ok(fixture.calls.some(c => c[0] === 'in' && c[1] === 'status' && JSON.stringify(c[2]) === JSON.stringify(['published', 'sold_out', 'cancelled'])));
  assert.ok(fixture.calls.some(c => c[0] === 'eq' && c[1] === 'status' && c[2] === 'completed'));
  // Archived events are hidden (RLS plus explicit filter on both queries).
  assert.equal(fixture.calls.filter(c => c[0] === 'is' && c[1] === 'archived_at' && c[2] === null).length, 2);
  assert.ok(fixture.calls.some(c => c[0] === 'limit' && c[1] === module.PAST_EVENT_LIMIT));
  assert.ok(fixture.calls.some(c => c[0] === 'gte' && c[1] === 'starts_at' && c[2] === NOW.toISOString()));
  assert.ok(fixture.calls.some(c => c[0] === 'order' && c[1] === 'starts_at' && c[2].ascending === true));
  assert.ok(fixture.calls.some(c => c[0] === 'order' && c[1] === 'starts_at' && c[2].ascending === false));
  assert.doesNotMatch(fixture.calls.find(c => c[0] === 'select')[1], /\*|capacity|profiles|people|orders|claim_token/);
});

test('a failing past-events query never hides the upcoming programme', async () => {
  for (const second of [{ data: null, error: { message: 'private provider detail' } }, new Error('private provider detail')]) {
    const result = await service(publicClient({ data: [EVENT], error: null }, second)).module.loadPublicEvents(NOW);
    assert.equal(result.status, 'success');
    assert.deepEqual(Array.from(result.events, e => e.slug), [EVENT.slug]);
    assert.equal(result.past.length, 0);
    assert.doesNotMatch(JSON.stringify(result), /private provider/);
  }
});

test('event detail excludes archived events', async () => {
  const fixture = publicClient({ data: null, error: null });
  assert.equal((await service(fixture).module.loadEventDetail(EVENT.slug, NOW)).status, 'not_found');
  assert.ok(fixture.calls.some(c => c[0] === 'is' && c[1] === 'archived_at' && c[2] === null));
});

test('visitor detail gates active sale-window tickets behind a verified published parent', async () => {
  const fixture = publicClient({ data: { ...EVENT, purchaser_email: 'private@example.invalid', capacity: 100 }, error: null },
    { data: [TICKET, { ...TICKET, id: 'inactive', active: false }, { ...TICKET, id: 'other', event_id: 'other' },
      { ...TICKET, id: 'future', sales_start: '2031-01-01T00:00:00Z' }, { ...TICKET, id: 'expired', sales_end: '2029-01-01T00:00:00Z' },
      { ...TICKET, id: 'zero', quantity_available: 0 }, { ...TICKET, id: 'invalid', price_cents: null }], error: null });
  const { module } = service(fixture);
  assert.equal(typeof module.loadEventDetail, 'function', 'Published event detail loader has not been implemented');
  const result = await module.loadEventDetail(EVENT.slug, NOW);
  assert.equal(result.status, 'success');
  assert.equal(result.tickets.status, 'success');
  assert.deepEqual(Array.from(result.tickets.ticketTypes, t => t.id), [TICKET.id]);
  assert.equal(JSON.stringify(result).includes('private@example.invalid'), false);
  assert.equal('capacity' in result.event, false);
  assert.equal('event_id' in result.tickets.ticketTypes[0], false);
  assert.ok(fixture.calls.some(c => c[0] === 'eq' && c[1] === 'event_id' && c[2] === EVENT.id));
  assert.ok(fixture.calls.some(c => c[0] === 'eq' && c[1] === 'active' && c[2] === true));
});

test('visitor public projection drops token-bearing image URLs before rendering or serialization', async () => {
  const fixture = publicClient({ data: [{ ...EVENT, featured_image_url: 'https://images.example.invalid/image.jpg?token=synthetic-private', internal_note: 'private note' }], error: null });
  const result = await service(fixture).module.loadPublicEvents(NOW);
  assert.equal(result.status, 'success');
  assert.equal(result.events[0].featured_image_url, null);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private|private note/);
});

for (const [label, response] of [['empty', { data: [], error: null }], ['optional fields', { data: [{ id: EVENT.id, name: EVENT.name, slug: EVENT.slug, starts_at: EVENT.starts_at, status: 'published' }], error: null }]]) {
  test(`visitor discovery handles ${label} without fabricated content`, async () => {
    const result = await service(publicClient(response)).module.loadPublicEvents(NOW);
    assert.equal(result.status, 'success');
    if (label === 'empty') assert.equal(result.events.length, 0);
    else for (const key of ['short_description', 'description', 'location_name', 'location_address', 'ends_at', 'featured_image_url']) assert.equal(result.events[0][key], null);
  });
}

for (const [label, response] of [['returned error', { data: [EVENT], error: { message: 'private provider detail' } }],
  ['thrown error', new Error('private provider detail')], ['malformed response', { data: {}, error: null }]]) {
  test(`visitor discovery sanitizes ${label}`, async () => {
    const { module, logs } = service(publicClient(response));
    const result = await module.loadPublicEvents(NOW);
    assert.equal(result.status, 'error');
    assert.doesNotMatch(JSON.stringify(result), /private|Synthetic/);
    assert.deepEqual(logs, []);
  });
}

for (const data of [null, { ...EVENT, status: 'draft' }, { ...EVENT, slug: 'different' }]) {
  test('non-public, missing or mismatched parent never loads ticket categories', async () => {
    const fixture = publicClient({ data, error: null });
    assert.equal((await service(fixture).module.loadEventDetail(EVENT.slug, NOW)).status, 'not_found');
    assert.equal(fixture.calls.filter(c => c[0] === 'from').length, 1);
  });
}

for (const response of [{ data: [TICKET], error: { message: 'private provider detail' } }, new Error('private provider detail'), { data: null, error: null }]) {
  test('ticket service failures retain public event details without inventing availability', async () => {
    const fixture = publicClient({ data: EVENT, error: null }, response);
    const { module, logs } = service(fixture);
    const result = await module.loadEventDetail(EVENT.slug, NOW);
    assert.equal(result.status, 'success');
    assert.equal(result.event.name, EVENT.name);
    assert.equal(result.tickets.status, 'error');
    assert.doesNotMatch(JSON.stringify(result), /private provider/);
    assert.deepEqual(logs, []);
  });
}

test('unsafe slugs and invalid clock fail without a database request', async () => {
  const fixture = publicClient();
  const { module } = service(fixture);
  for (const slug of ['../private', '//external', 'event?query', '']) assert.equal((await module.loadEventDetail(slug, NOW)).status, 'not_found');
  assert.equal((await module.loadPublicEvents(new Date('invalid'))).status, 'error');
  assert.equal(fixture.calls.length, 0);
});
