import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const path = new URL('../supabase/migrations/20261114180000_event_administration.sql', import.meta.url);
const sql = () => { assert.ok(existsSync(path), 'A11 migration proposal must exist'); return readFileSync(path, 'utf8'); };
test('A11 fails closed on applied inventory, source, role, RLS and legacy attestations', () => {
  const s = sql();
  for (const token of ['nod_checkout_private','claim_ticket_for_user(uuid,text)','create_checkout_draft(text,text,text,jsonb,integer)','pg_get_functiondef','rolbypassrls','rolsuper','relrowsecurity','nod.admin_legacy_attested','nod.admin_source_manifest','nod.admin_writers_quiesced','profile_roles','profiles','completed']) assert.ok(s.includes(token), token);
  assert.doesNotMatch(s, /ALTER\s+TYPE|GRANT\s+\w+\s+TO\s+(?:admin|owner)|INSERT\s+INTO\s+public\.profile_roles/i);
});
const functions = () => [...sql().matchAll(/CREATE FUNCTION ([\w.]+)\(([\s\S]*?)\)\s*RETURNS ([\s\S]*?)AS \$fn\$([\s\S]*?)\$fn\$;/g)];
const body = name => { const f = functions().find(x => x[1] === name); assert.ok(f, `Missing ${name}`); return f[4]; };
test('private notes never extend public events; one managed location model restricts public reads', () => {
  const s = sql();
  assert.match(s, /CREATE TABLE nod_admin_private\.event_details/);
  assert.match(s, /CREATE TABLE public\.locations/);
  assert.match(s, /CREATE POLICY[\s\S]*?ON public\.locations[\s\S]*?status = 'published'/);
  assert.doesNotMatch(s, /ALTER TABLE public\.events[^;]*organizer_notes/i);
  assert.match(s, /ADD COLUMN version integer NOT NULL DEFAULT 1/);
  assert.match(s, /Historical immediate events_slug_key uniqueness required/);
});
test('all nine service RPCs recheck the actor with revocation-serializing share locks', () => {
  const guard = body('nod_admin_private.authorize');
  assert.match(guard, /public\.profiles[\s\S]*?FOR SHARE/);
  assert.match(guard, /public\.profile_roles[\s\S]*?FOR SHARE/);
  assert.match(guard, /active[\s\S]*?'owner','admin'/);
  assert.doesNotMatch(guard, /email|jwt|metadata/i);
  for (const name of ['access','dashboard','events','event','locations','registrations','save_event','save_location','save_ticket_type']) {
    const f = functions().find(x => x[1] === `public.nod_admin_${name}`);
    assert.ok(f, name); assert.match(f[3], /SECURITY DEFINER SET search_path = ''/);
    assert.match(f[4], /PERFORM nod_admin_private\.authorize\(p_actor_id\)/);
  }
});
test('read projections explicitly exclude private registration identifiers and paginate deterministically', () => {
  const b = body('public.nod_admin_registrations');
  for (const key of ['order_number','category_name','quantity','order_status','inventory_state','payment_state','hasMore']) assert.ok(b.includes(`'${key}'`),key);
  assert.doesNotMatch(b, /customer|holder|provider_payment|claim|jsonb_agg\(o\)|to_jsonb\(o\)/i);
  assert.match(b, /LIMIT 21/); assert.match(b, /ORDER BY o\.order_number, tt\.id/);
  for (const name of ['events','locations']) assert.match(body(`public.nod_admin_${name}`), /LIMIT 21/);
});
test('SQL-side strict validation rejects unknown/missing keys, coercions, unsafe URLs and naive time', () => {
  assert.match(body('nod_admin_private.object_keys'), /p_value \?& p_keys/);
  assert.match(body('nod_admin_private.object_keys'), /p_value - p_keys/);
  assert.match(body('nod_admin_private.checked_value'), /jsonb_typeof/);
  assert.match(body('nod_admin_private.checked_value'), /2147483647/);
  assert.match(body('nod_admin_private.checked_value'), /https:\/\//);
  assert.match(body('nod_admin_private.checked_value'), /isfinite/);
  for (const name of ['event','location','ticket']) assert.match(body(`nod_admin_private.validate_${name}`), /object_keys/);
});
// STATIC approximation only: extract a tiny, asserted regex-only source grammar.
// No eval, SQL parser, PostgreSQL execution, DNS resolution or database connection.
// JS/PG regex engines are not equivalent; fixtures exercise their shared ASCII subset.
function regexPredicates(source, separator) {
  const matches = [...source.matchAll(/s\s+(!?~\*?)\s+'([^']*)'/g)];
  assert.ok(matches.length, 'source must contain regex predicates');
  const residue = source.replace(/s\s+(!?~\*?)\s+'([^']*)'/g, 'P').trim();
  assert.equal(residue, matches.map(() => 'P').join(` ${separator} `), 'unsupported source predicate grammar');
  return matches.map(([, op, pattern]) => {
    // Only this explicit POSIX class is translated. Other regex source is literal.
    const re = new RegExp(pattern.replaceAll('[[:space:]', '[\\s'), op.endsWith('*') ? 'i' : '');
    return value => op.startsWith('!') ? !re.test(value) : re.test(value);
  });
}
function sourceMapAccepts(value) {
  if (value === null) return true; // nullable map_url spec, asserted below
  const b = body('nod_admin_private.checked_value');
  const unsafe = b.match(/IF p_kind IN \('image','map'\) AND ([^\n]+) THEN/);
  const branch = b.match(/IF (s ~ '\^https:[\s\S]*?) THEN([\s\S]*?)RETURN pg_catalog.to_jsonb\(s\);/);
  assert.ok(unsafe && branch, 'HTTPS return branch must be recognized');
  const common = branch[1].replace(/\s+/g, ' ').replace(" AND (p_kind='map' OR s ~* '\\.(svg|png|jpe?g|webp|avif)$')", '');
  const predicates = [...regexPredicates(unsafe[1], 'AND'), ...regexPredicates(common, 'AND')];
  const guard = branch[2].match(/IF p_kind='map' AND \(([\s\S]*?)\) THEN\s+RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='[^']+';\s+END IF;\s*$/);
  assert.ok(guard, 'map-only rejection guard must raise NOD81 before HTTPS return');
  const denied = regexPredicates(guard[1].replace(/\s+/g, ' ').trim(), 'OR');
  const s = value.trim();
  return value.length <= 2048 && s.length > 0 && predicates.every(p => p(s)) && !denied.some(p => p(s));
}

test('static source-extracted map predicates reject HTTP-denied targets before service save/list projection', () => {
  const { parseLocationInput, projectAdminLocation } = loadTsModule('lib/admin-contract.ts').module;
  const fixture = map_url => ({ name: 'Venue', address: 'Street 1', city: null, postal_code: null, country: null, description: null, active: true, map_url });
  const rejected = [
    'https://localhost/a', 'https://10.1.2.3/a', 'https://intranet/a',
    ...['localhost','local','internal','lan','home','arpa'].flatMap(tld => [`https://venue.${tld}/a`, `https://VENUE.${tld.toUpperCase()}:443/a`]),
    ...['0.0.0.0','0.255.255.255','10.0.0.0','10.255.255.255','127.0.0.1','127.255.255.255',
      '169.254.0.0','169.254.255.255','172.16.0.0','172.31.255.255','192.168.0.0','192.168.255.255',
      '100.64.0.0','100.127.255.255','224.0.0.0','239.255.255.255','255.255.255.255',
      '2130706433','127.1','0177.0.0.1','0x7f000001','0x7f.0.0.1','012.0.0.1','[::1]','[::ffff:10.1.2.3]'].map(host => `https://${host}/a`),
    'https://maps.example.org:65536/a', 'https://maps.example.org:99999/a',
    'http://maps.example.org/a', 'https://u:p@maps.example.org/a', 'https://maps.example.org/#x',
    'https://maps.example.org/?token=x', 'https://maps.example.org/?api%5Fkey=x',
  ];
  for (const url of rejected) {
    assert.equal(parseLocationInput(fixture(url)), null, `HTTP rejects ${url}`);
    assert.equal(projectAdminLocation({ ...fixture(url), id: '12345678-1234-1234-1234-123456789abc', version: 1 }), null, `projection rejects ${url}`);
    assert.equal(sourceMapAccepts(url), false, `SQL source predicates must reject ${url}`);
  }
  const accepted = [null, 'https://maps.example.org/a', 'https://MAPS.EXAMPLE.ORG:65535/a',
    'https://10.maps.example.org/a', 'https://172.16.maps.example.org/a', 'https://notlocalhost.example.org/a',
    ...['1.0.0.0','9.255.255.255','11.0.0.0','100.63.255.255','100.128.0.0','126.255.255.255',
      '128.0.0.0','169.253.255.255','169.255.0.0','172.15.255.255','172.32.0.0','192.167.255.255',
      '192.169.0.0','223.255.255.255'].map(host => `https://${host}:443/a`)];
  for (const url of accepted) {
    assert.equal(sourceMapAccepts(url), true, `SQL source predicates accept ${url}`);
    assert.ok(parseLocationInput(fixture(url)), `HTTP accepts ${url}`);
    assert.ok(projectAdminLocation({ ...fixture(url), id: '12345678-1234-1234-1234-123456789abc', version: 1 }), `list projection accepts ${url}`);
  }
  for (const url of ['https://maps.example.org/?q=Main%20Street', 'https://maps.example.org./a', 'https://010.0.0.1/a']) {
    assert.ok(parseLocationInput(fixture(url)), `HTTP permits conservative SQL exclusion ${url}`);
    assert.ok(projectAdminLocation({ ...fixture(url), id: '12345678-1234-1234-1234-123456789abc', version: 1 }));
    assert.equal(sourceMapAccepts(url), false, `SQL remains conservatively narrower ${url}`);
  }
  const spec = JSON.parse(body('nod_admin_private.validate_location').match(/specs constant jsonb := '([^']+)'/)[1]);
  assert.deepEqual(spec.map_url, ['map', 2048, true, 1]);
  assert.match(body('public.nod_admin_save_location'), /payload := nod_admin_private\.validate_location\(p_location\)/);
  assert.match(body('public.nod_admin_locations'), /nod_admin_private\.location_json\(l\)/);
  assert.match(body('nod_admin_private.location_json'), /'map_url',l\.map_url/);
});

test('source-extracted map predicates conservatively reject every xn-- hostname label', async t => {
  const { parseLocationInput, projectAdminLocation } = loadTsModule('lib/admin-contract.ts').module;
  const fixture = map_url => ({ name: 'Venue', address: 'Street 1', city: null, postal_code: null, country: null, description: null, active: true, map_url });
  const cases = [
    ['https://xn--a.example.org/a', false],
    ['https://maps.xn--a/a', false],
    ['https://maps.xn--a.example.org/a', false],
    ['  https://MAPS.XN--A.EXAMPLE.ORG:443/a  ', false],
    // Valid ACE is intentionally excluded by SQL, not by the HTTP contract.
    ['https://xn--bcher-kva.example.org/a', true],
    ['https://maps.xn--bcher-kva.example.org/a', true],
    ['https://maps.xn--p1ai/a', true],
    ['  https://MAPS.XN--BCHER-KVA.EXAMPLE.ORG:443/a  ', true],
  ];
  for (const [url, httpAccepts] of cases) {
    await t.test(url, () => {
      if (!httpAccepts) assert.throws(() => new URL(url), TypeError, 'malformed ACE must reproduce Node URL rejection');
      else assert.ok(new URL(url), 'representative valid ACE must parse');
      assert.equal(Boolean(parseLocationInput(fixture(url))), httpAccepts, 'HTTP contract is unchanged');
      assert.equal(Boolean(projectAdminLocation({ ...fixture(url), id: '12345678-1234-1234-1234-123456789abc', version: 1 })), httpAccepts, 'list projection contract is unchanged');
      assert.equal(sourceMapAccepts(url), false, `SQL source predicates must reject ${url}`);
    });
  }
  for (const url of ['https://notxn--a.example.org/a', 'https://maps.example.org/xn--a', 'https://11.0.0.1:443/a']) {
    assert.equal(sourceMapAccepts(url), true, `ordinary DNS/IP or path remains admitted: ${url}`);
    assert.ok(parseLocationInput(fixture(url)));
    assert.ok(projectAdminLocation({ ...fixture(url), id: '12345678-1234-1234-1234-123456789abc', version: 1 }));
  }
});

test('mutations lock event then sorted categories before fresh-clock quota/hold checks, preserving orders', () => {
  const lock = body('nod_admin_private.lock_event');
  assert.match(lock, /public\.events[\s\S]*?FOR UPDATE[\s\S]*?public\.ticket_types[\s\S]*?ORDER BY tt\.id FOR UPDATE/);
  const cap = body('nod_admin_private.check_capacity');
  assert.match(cap, /clock_timestamp\(\)/); assert.match(cap, /inventory_state = 'committed'/);
  assert.match(cap, /inventory_state = 'reserved' AND o\.expires_at > v_at/);
  assert.match(cap, /SUM\(tt\.quantity_available::bigint\)/);
  for (const name of ['save_event','save_ticket_type']) {
    const b=body(`public.nod_admin_${name}`);
    assert.ok(b.indexOf('lock_event')<b.indexOf('check_capacity'));
    assert.match(b,/p_expected_version/); assert.match(b,/version=.*version\+1/);
  }
  assert.doesNotMatch(sql(), /(?:UPDATE|DELETE FROM|INSERT INTO) public\.(?:orders|order_items)|DELETE FROM public\.ticket_types/i);
});
test('publication uses actual enum, terminal completion, managed active venue, active category and explicit confirmation', () => {
  const b=body('nod_admin_private.check_publication');
  for (const token of ['starts_at','ends_at','description','location_id','active','sales_start','sales_end','clock_timestamp']) assert.ok(b.includes(token),token);
  const save=body('public.nod_admin_save_event');
  assert.match(save,/p_confirm_transition/); assert.match(save,/'completed','cancelled'/);
  assert.match(save,/status <> 'draft'/); assert.match(save,/location_name=CASE[\s\S]*?ELSE l\.name END/);
  assert.doesNotMatch(body('public.nod_admin_save_location'),/UPDATE public\.events/);
});
test('every function has empty search_path and private denial; public entry ACLs checked after grants', () => {
  const s=sql();
  for (const f of functions()) assert.match(f[3],/SECURITY DEFINER SET search_path = ''/);
  assert.match(s,/REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(s,/has_function_privilege\('service_role',f\.oid,'EXECUTE'\)/);
  assert.match(s,/\$verify\$;\s*COMMIT;/);
});
test('existing slug uniqueness is verified, browser role-model writes revoked without inserting roles', () => {
  const s=sql();
  assert.match(s,/events_slug_key/); assert.match(s,/indisunique[\s\S]*?indisvalid[\s\S]*?indimmediate/);
  assert.doesNotMatch(s,/CREATE UNIQUE INDEX[^;]*public\.events\(slug\)/);
  assert.match(s,/REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public\.profile_roles/);
  assert.match(s,/REVOKE INSERT \(profile_id,role,created_at\), UPDATE \(profile_id,role,created_at\)/);
  assert.doesNotMatch(s,/INSERT INTO public\.profile_roles/);
});
test('dashboard projects a named events row, not an untyped subquery record', () => {
  const b=body('public.nod_admin_dashboard');
  assert.doesNotMatch(b,/event_json\(q\)/); assert.match(b,/event_json\(e\)/);
});
test('postconditions reject inherited write grants and foreign default function ACLs', () => {
  const s=sql().split('DO $verify$')[1];
  for (const token of ["has_any_column_privilege(r,'public.profile_roles','INSERT')","has_any_column_privilege(r,'public.profile_roles','UPDATE')","has_table_privilege(r,'public.profile_roles','DELETE,TRUNCATE,REFERENCES,TRIGGER')",'a.grantee NOT IN']) assert.ok(s.includes(token),token);
});
test('SQL timestamp cast errors map to NOD81 and reviewed manifest includes implicit trigger sources', () => {
  const s=sql();
  assert.match(body('nod_admin_private.checked_value'),/SQLSTATE '22007'[\s\S]*?SQLSTATE '22009'/);
  assert.match(s,/'handle_new_user','set_updated_at'/);
});
test('each payload allowlist is exactly the coordinated snake_case contract', () => {
  const keys = {
    event: ['name','slug','short_description','description','starts_at','ends_at','capacity','status','catering_included','featured_image_url','location_id','event_type','registration_opens_at','registration_closes_at','organizer_notes'],
    location: ['name','address','city','postal_code','country','description','map_url','active'],
    ticket: ['name','description','price_cents','quantity_available','sales_start','sales_end','active','catering_included'],
  };
  for (const [name, expected] of Object.entries(keys)) {
    const b=body(`nod_admin_private.validate_${name}`);
    const spec=JSON.parse(b.match(/specs constant jsonb := '([^']+)'/)[1]);
    assert.deepEqual(Object.keys(spec).sort(), [...expected].sort());
    const list=b.match(/object_keys\(p_value,ARRAY\[([^\]]+)\]/)[1].match(/'([^']+)'/g).map(v=>v.slice(1,-1));
    assert.deepEqual(list.sort(),[...expected].sort());
  }
});
test('service entrypoint identities and effective ACLs match the shared RPC shapes', () => {
  const s=sql();
  const signatures=['access(uuid)','dashboard(uuid)','events(uuid,integer,text)','event(uuid,uuid)','locations(uuid,integer)','registrations(uuid,uuid,integer)','save_event(uuid,uuid,integer,jsonb,boolean)','save_location(uuid,uuid,integer,jsonb)','save_ticket_type(uuid,uuid,uuid,integer,jsonb)'];
  for (const sig of signatures) {
    assert.ok(s.includes(`REVOKE ALL ON FUNCTION public.nod_admin_${sig} FROM PUBLIC, anon, authenticated, service_role;`),sig);
    assert.ok(s.includes(`GRANT EXECUTE ON FUNCTION public.nod_admin_${sig} TO service_role;`),sig);
  }
  assert.equal(functions().filter(f=>f[1].startsWith('public.')).length,signatures.length);
  assert.match(body('nod_admin_private.page'),/NOT BETWEEN 1 AND 10000/);
});
test('legacy unmanaged venue snapshots survive unrelated saves; managed save refresh is explicit', () => {
  const b=body('public.nod_admin_save_event');
  assert.match(b,/old\.location_id IS NULL THEN old\.location_name ELSE l\.name END/);
  assert.match(b,/old\.location_id IS NULL THEN old\.location_address ELSE l\.address END/);
});
test('terminal cancellation confirmation and sold-out transitions match the application lifecycle',()=>{
 const save=body('public.nod_admin_save_event');
 assert.match(save,/old.status='published' OR e.status IN \('completed','cancelled'\)/);
 assert.match(save,/e.status='sold_out' AND old.status NOT IN \('published','sold_out'\)/);
});

test('operator documentation clearly distinguishes static evidence from unverified PostgreSQL execution', () => {
  const p=new URL('../docs/event-administration-sql.txt',import.meta.url);
  assert.ok(existsSync(p),'A11 operator document must exist');
  const d=readFileSync(p,'utf8');
  for (const token of ['UNVERIFIED','rollback','A04','A09','NODE_ENV','production','source_manifest','organizer_notes','registration_opens_at','No SQL']) assert.ok(d.includes(token),token);
  for (const token of ['source-extracted predicates', 'not SQL execution', 'does not cancel or refund orders', 'does not stop existing A09 fulfillment', 'planning only', 'fractional']) assert.ok(d.includes(token), token);
});
