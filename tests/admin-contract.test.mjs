import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const contract = () => loadTsModule('lib/admin-contract.ts').module;
const ID = '12345678-1234-1234-1234-123456789abc';
const event = (overrides = {}) => ({
  name: ' Test battle ', slug: 'test-battle', short_description: null, description: null,
  starts_at: '2030-06-01T10:00:00Z', ends_at: null, capacity: null, status: 'draft',
  catering_included: false, featured_image_url: null, location_id: null, event_type: null,
  registration_opens_at: null, registration_closes_at: null, organizer_notes: null, ...overrides,
});
const plain = value => JSON.parse(JSON.stringify(value));
const location = (overrides = {}) => ({ name: ' Venue ', address: ' Street 1 ', city: null, postal_code: null, country: null, description: null, map_url: null, active: true, ...overrides });
const ticket = (overrides = {}) => ({ name: ' Ticket ', description: null, price_cents: 0, quantity_available: null, sales_start: null, sales_end: null, active: true, catering_included: false, ...overrides });

 test('locations and tickets enforce exact own keys, nullable optionals, string limits and boolean/int4 bounds', () => {
  const { parseLocationInput, parseTicketInput } = contract();
  for (const [parse, fixture] of [[parseLocationInput, location], [parseTicketInput, ticket]]) {
    assert.equal(parse(fixture()).name, fixture().name.trim());
    for (const key of Object.keys(fixture())) {
      const missing = fixture(); delete missing[key];
      assert.equal(parse(missing), null, key);
      assert.equal(parse(fixture({ [key]: undefined })), null, key);
    }
    for (const value of [[], null, fixture({ extra: true }), Object.assign(Object.create({ injected: true }), fixture())]) assert.equal(parse(value), null);
    assert.equal(parse(fixture({ active: 'true' })), null);
    assert.equal(parse(fixture({ name: 'a'.repeat(161) })), null);
    assert.equal(parse(fixture({ description: 'a'.repeat(2001) })), null);
  }
  for (const [key, max] of [['address', 500], ['city', 120], ['postal_code', 32], ['country', 80]]) {
    assert.ok(parseLocationInput(location({ [key]: 'a'.repeat(max) })));
    assert.equal(parseLocationInput(location({ [key]: 'a'.repeat(max + 1) })), null);
  }
  assert.equal(parseLocationInput(location({ address: ' ' })), null);
  for (const key of ['price_cents', 'quantity_available']) {
    for (const value of [-1, 1.5, 2147483648, Number.MAX_SAFE_INTEGER, NaN, Infinity, '0']) assert.equal(parseTicketInput(ticket({ [key]: value })), null, key);
    for (const value of [0, 2147483647]) assert.ok(parseTicketInput(ticket({ [key]: value })));
  }
  assert.equal(parseTicketInput(ticket({ price_cents: null })), null);
  assert.equal(parseTicketInput(ticket({ catering_included: 1 })), null);
  assert.equal(parseTicketInput(ticket({ sales_start: '2030-02-30T00:00:00Z' })), null);
  assert.equal(parseTicketInput(ticket({ sales_end: '2030-06-01T10:00:00' })), null);
  assert.equal(parseTicketInput(ticket({ sales_start: '2030-06-01T10:00:00Z', sales_end: '2030-06-01T12:00:00+02:00' })), null);
  assert.ok(parseTicketInput(ticket({ sales_start: '2030-06-01T10:00:00+02:00', sales_end: '2030-06-01T10:00:00Z' })));
});

test('map URLs require bounded public HTTPS without credentials, local targets or secret parameters', () => {
  const { parseLocationInput: parse } = contract();
  for (const map_url of ['http://maps.example.org', '//maps.example.org', 'javascript:alert(1)', 'https://user:pass@maps.example.org', 'https://localhost/a', 'https://venue.local/a', 'https://intranet/a', 'https://127.0.0.1/a', 'https://2130706433/a', 'https://10.1.2.3/a', 'https://169.254.169.254/', 'https://[::1]/a', 'https://maps.example.org/?token=x', 'https://maps.example.org/?API_KEY=x', 'https://maps.example.org/?access%5Ftoken=x', 'https://maps.example.org/?signature=x', 'https://maps.example.org/#access_token=x', 'https://maps.example.org/' + 'a'.repeat(2048)]) assert.equal(parse(location({ map_url })), null, map_url);
  for (const map_url of [null, 'https://maps.example.org/place?q=Main%20Street&lat=52&lon=5', 'https://www.openstreetmap.org/?mlat=52&mlon=5']) assert.ok(parse(location({ map_url })));
});

test('publication transitions allow new drafts only, guard terminal states and require publish readiness', () => {
  const { publicationTransitionAllowed: allowed } = contract();
  const now = Date.parse('2030-05-01T10:00:00Z');
  const ready = (status = 'published', overrides = {}) => event({ status, description: 'Battle details', location_id: ID, ends_at: '2030-06-01T12:00:00Z', ...overrides });
  assert.equal(allowed(null, 'draft', event(), now), true);
  for (const to of ['published', 'sold_out', 'completed', 'cancelled']) assert.equal(allowed(null, to, ready(to), now), false);
  assert.equal(allowed('draft', 'published', ready(), now), true);
  assert.equal(allowed('published', 'published', ready(), now), true);
  for (const override of [{ description: null }, { description: ' ' }, { location_id: null }, { ends_at: null }, { starts_at: '2030-05-01T10:00:00Z' }, { ends_at: '2030-04-01T10:00:00Z' }]) assert.equal(allowed('draft', 'published', ready('published', override), now), false);
  for (const from of ['completed', 'cancelled']) {
    for (const to of ['draft', 'published', 'sold_out', 'completed', 'cancelled'].filter(to => to !== from)) assert.equal(allowed(from, to, ready(to), now), false);
  }
  const ended = ready('completed', { starts_at: '2030-04-01T10:00:00Z', ends_at: '2030-05-01T10:00:00Z' });
  assert.equal(allowed('published', 'completed', ended, now), true);
  assert.equal(allowed('completed', 'completed', ended, now), true);
  assert.equal(allowed('published', 'completed', ready('completed'), now), false);
  assert.equal(allowed('published', 'completed', ready('completed', { ends_at: null }), now), false);
  assert.equal(allowed('cancelled', 'cancelled', ready('cancelled'), now), true);
  assert.equal(allowed('published', 'draft', ready('draft'), now), true);
  assert.equal(allowed('draft', 'sold_out', ready('sold_out'), now), false);
  assert.equal(allowed('published', 'sold_out', ready('sold_out'), now), true);
  assert.equal(allowed('sold_out', 'published', ready(), now), true);
  for (const from of ['', 'archived', undefined]) assert.equal(allowed(from, 'draft', event(), now), false);
  assert.equal(allowed('draft', 'published', ready('draft'), now), false);
  assert.equal(allowed('draft', 'published', ready(), NaN), false);
  assert.equal(allowed('draft', 'published', ready(), Infinity), false);
  assert.equal(allowed('draft', 'published', ready('published', { extra: true }), now), false);
  assert.equal(allowed(null, 'draft', event()), true);
});

test('admin projections validate exact required shapes and redact all unrelated private fields', () => {
  const c = contract();
  const fixtures = [
    [c.projectAdminEvent, { ...event(), id: ID, version: 1, location_name: null, location_address: null }, ['id', 'version', 'location_name', 'location_address']],
    [c.projectAdminLocation, { ...location(), id: ID, version: 1 }, ['id', 'version']],
    [c.projectAdminTicketType, { ...ticket(), id: ID, event_id: ID, version: 1 }, ['id', 'version', 'event_id']],
  ];
  for (const [project, fixture, keys] of fixtures) {
    const input = { ...fixture, customer_email: 'private@example.org', created_by: ID, claim_hash: 'secret', provider_id: 'secret', profile: { email: 'private@example.org' } };
    Object.defineProperty(input, 'secret_getter', { get() { throw Error('must not read extras'); }, enumerable: true });
    const result = project(input);
    assert.ok(result);
    assert.deepEqual(Object.keys(result).sort(), Object.keys(fixture).sort());
    assert.equal(result.name, fixture.name.trim());
    assert.equal(JSON.stringify(result).includes('secret'), false);
    assert.equal(JSON.stringify(result).includes('private@example.org'), false);
    assert.equal(input.name, fixture.name);
    for (const key of Object.keys(fixture)) {
      const missing = { ...fixture }; delete missing[key];
      assert.equal(project(missing), null, `missing ${key}`);
    }
    for (const version of [0, -1, 1.5, '1', Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(project({ ...fixture, version }), null);
    assert.equal(project({ ...fixture, id: 'not-a-uuid' }), null);
    assert.equal(project({ ...fixture, name: 4 }), null);
    assert.equal(project(Object.assign(Object.create({ leak: true }), fixture)), null);
    for (const key of keys) assert.equal(project(Object.defineProperty({ ...fixture }, key, { get() { throw Error('must not read accessor'); }, enumerable: true })), null);
  }
  assert.equal(c.projectAdminTicketType({ ...ticket(), id: ID, event_id: 'invalid', version: 1 }), null);
  assert.equal(c.projectAdminEvent({ ...event(), id: ID, version: 1, location_name: 9, location_address: null }), null);
  assert.equal(c.projectAdminEvent({ ...event(), id: ID, version: 1, location_name: null, location_address: 'a'.repeat(501) }), null);
  assert.equal(c.projectAdminEvent({ ...event(), id: ID, version: 1, location_name: null, location_address: null, status: 'archived' }), null);
});

test('registration projection exposes only coordinated aggregate fields with real paid/status/count domains', () => {
  const { projectAdminRegistration: project } = contract();
  const fixture = { order_number: 42, category_name: ' Standard ', quantity: 2, order_status: 'paid', inventory_state: 'committed', payment_state: 'paid' };
  const privateFields = { customer_name: 'PII', customer_email: 'PII', holder_name: 'PII', holder_email: 'PII', provider_id: 'PII', claim_hash: 'PII', token: 'PII', id: ID, order_id: ID, profile_id: ID };
  assert.deepEqual(plain(project({ ...fixture, ...privateFields })), { ...fixture, category_name: 'Standard' });
  for (const key of Object.keys(fixture)) {
    const missing = { ...fixture }; delete missing[key];
    assert.equal(project(missing), null, key);
  }
  for (const order_number of [0, -1, 1.2, '1', Number.MAX_SAFE_INTEGER + 1, Infinity]) assert.equal(project({ ...fixture, order_number }), null);
  assert.ok(project({ ...fixture, order_number: Number.MAX_SAFE_INTEGER }));
  for (const quantity of [0, -1, 1.2, '1', 2147483648]) assert.equal(project({ ...fixture, quantity }), null);
  for (const category_name of [null, '', 'a'.repeat(161)]) assert.equal(project({ ...fixture, category_name }), null);
  assert.equal(project({ ...fixture, order_status: 'confirmed' }), null);
  assert.equal(project({ ...fixture, inventory_state: 'unknown' }), null);
  assert.equal(project({ ...fixture, payment_state: 'confirmed' }), null);
  for (const order_status of ['pending', 'paid', 'cancelled', 'refunded', 'expired']) assert.ok(project({ ...fixture, order_status }));
  for (const inventory_state of ['reserved', 'committed', 'released', 'payment_review']) assert.ok(project({ ...fixture, inventory_state }));
  for (const payment_state of ['unpaid', 'paid', 'payment_review', 'refunded']) assert.ok(project({ ...fixture, payment_state }));
});

test('event inputs require every exact own key and return a trimmed detached allowlist', () => {
  const { parseEventInput: parse } = contract();
  const input = event();
  const result = parse(input);
  assert.equal(result.name, 'Test battle');
  assert.notEqual(result, input);
  assert.equal(input.name, ' Test battle ');
  for (const key of Object.keys(input)) {
    const missing = { ...input }; delete missing[key];
    assert.equal(parse(missing), null, key);
    assert.equal(parse({ ...input, [key]: undefined }), null, key);
  }
  for (const value of [null, [], 'event', 1, { ...input, extra: true }, Object.assign(Object.create({ injected: true }), input), Object.assign(Object.create(input), {})]) {
    assert.equal(parse(value), null);
  }
  assert.equal(parse({ ...input, [Symbol('extra')]: true }), null);
  assert.equal(parse(Object.defineProperty({ ...input }, 'hidden', { value: true })), null);
  assert.equal(parse(Object.defineProperty({ ...input }, 'name', { get() { throw Error('getter must not run'); }, enumerable: true })), null);
  assert.ok(parse(Object.assign(Object.create(null), input)));
});

test('event validation rejects bounds, coercions, invalid slug/UUID/status/image and accepts all actual statuses', () => {
  const { parseEventInput: parse } = contract();
  const invalid = {
    name: ['', ' '.repeat(3), 'a'.repeat(161), 9], slug: ['Bad-Slug', '-bad', 'bad-', 'two--dashes', 'a_b', 'a'.repeat(161), 'bad\nslug'],
    short_description: ['a'.repeat(501), 4], description: ['a'.repeat(20001)], organizer_notes: ['a'.repeat(10001)],
    capacity: [0, -1, 1.5, 2147483648, Infinity, NaN, '1'], catering_included: [0, 'false', null],
    location_id: ['', 'not-a-uuid', ID + '\n'], event_type: ['party', 'Indoor'], status: ['archived', 'confirmed', 'DRAFT'],
    featured_image_url: ['javascript:alert(1)', '/events/../secret.png', 'https://example.org/a.png?token=secret', 'https://u:p@example.org/a.png', 'a'.repeat(2049)],
  };
  for (const [key, values] of Object.entries(invalid)) for (const value of values) assert.equal(parse(event({ [key]: value })), null, `${key}: ${value}`);
  for (const status of ['draft', 'published', 'sold_out', 'completed', 'cancelled']) assert.ok(parse(event({ status })));
  assert.ok(parse(event({ name: 'a'.repeat(160), slug: 'a'.repeat(160), capacity: 2147483647, location_id: ID, featured_image_url: '/events/photo.webp' })));
  assert.ok(parse(event({ description: '<literal plaintext>', event_type: 'competition', featured_image_url: 'https://example.org/a.png' })));


});

test('event datetimes are real timezone-explicit instants with strict chronology', () => {
  const { parseEventInput: parse } = contract();
  for (const value of [null, '', '2030-06-01', '2030-06-01T10:00:00', '2030-02-30T10:00:00Z', '2030-13-01T10:00:00Z', '2030-06-01T24:00:00Z', '2030-06-01T10:60:00Z', '2030-06-01T10:00:60Z', '2030-06-01T10:00:00+24:00', '2030-06-01T10:00:00Z junk']) {
    assert.equal(parse(event({ starts_at: value })), null, String(value));
  }
  for (const key of ['ends_at', 'registration_opens_at', 'registration_closes_at']) {
    assert.ok(parse(event({ [key]: null })));
    assert.equal(parse(event({ [key]: '2030-02-30T09:00:00Z' })), null);
  }
  assert.ok(parse(event({ starts_at: '2032-02-29T10:00:00.123+02:00', ends_at: '2032-02-29T09:00:00Z' })));
  assert.equal(parse(event({ ends_at: '2030-06-01T12:00:00+02:00' })), null);
  assert.equal(parse(event({ registration_opens_at: '2030-06-02T10:00:00Z' })), null);
  assert.equal(parse(event({ registration_opens_at: '2030-06-01T10:00:00Z' })), null);
  assert.equal(parse(event({ registration_closes_at: '2030-06-02T10:00:00Z' })), null);
  assert.equal(parse(event({ registration_opens_at: '2030-05-01T10:00:00Z', registration_closes_at: '2030-05-01T10:00:00Z' })), null);
  assert.ok(parse(event({ registration_opens_at: '2030-05-01T10:00:00Z', registration_closes_at: '2030-06-01T10:00:00Z' })));
});
