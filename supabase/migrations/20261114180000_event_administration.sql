-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- A11 LOCAL-ONLY PROPOSAL; NOT APPLIED. PostgreSQL compilation and concurrency UNVERIFIED.
-- Requires separately approved A04 and A09. No grants of application roles, no repair/backfill.
BEGIN;
SET LOCAL search_path = '';
DO $preconditions$
DECLARE r text; t text; f record; manifest jsonb; actual jsonb;
BEGIN
  IF current_user <> 'postgres' OR pg_catalog.current_setting('server_version_num')::integer < 170000
     OR pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Trusted postgres / PostgreSQL 17 / READ COMMITTED required';
  END IF;
  -- NOD-19 reconciliation: hosted NOD has no migration history and the Supabase migration API
  -- assigns its own versions, so prerequisites are proven by their effects instead of history rows.
  IF pg_catalog.to_regnamespace('nod_checkout_private') IS NULL
     OR pg_catalog.to_regprocedure('public.claim_ticket_for_user(uuid,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.create_checkout_draft(text,text,text,jsonb,integer)') IS NULL THEN
    RAISE EXCEPTION 'A04 and A09 effects required; never run A11 first';
  END IF;
  IF pg_catalog.current_setting('nod.admin_legacy_attested',true) IS DISTINCT FROM 'reviewed_nonrepairing_v1'
     OR pg_catalog.current_setting('nod.admin_writers_quiesced',true) IS DISTINCT FROM 'attested' THEN
    RAISE EXCEPTION 'Reviewed legacy compatibility and quiesced writers required';
  END IF;
  -- Schema-only, reviewed post-A04/A09 source manifest; never derive approval from the target itself.
  -- Keys are exact regprocedure identities, values MD5 of pg_get_functiondef with CR removed.
  manifest := pg_catalog.current_setting('nod.admin_source_manifest',true)::jsonb;
  IF pg_catalog.jsonb_typeof(manifest) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Independently reviewed source manifest required';
  END IF;
  SELECT pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,
    pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_functiondef(p.oid),pg_catalog.chr(13),''))) INTO actual
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid=p.pronamespace
  WHERE n.nspname='nod_checkout_private' OR (n.nspname='public' AND p.proname IN
    ('claim_ticket_for_user','link_my_profile_to_person','create_checkout_draft','cancel_checkout_draft',
     'fulfill_paid_order','fulfill_paid_order_with_email','handle_new_user','set_updated_at'));
  IF manifest IS DISTINCT FROM actual OR actual IS NULL
     OR pg_catalog.to_regprocedure('public.claim_ticket_for_user(uuid,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.create_checkout_draft(text,text,text,jsonb,integer)') IS NULL
     OR pg_catalog.to_regprocedure('nod_checkout_private.lock_order(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Reviewed A04/A09 source precondition failed';
  END IF;
  IF pg_catalog.to_regclass('public.locations') IS NOT NULL
     OR pg_catalog.to_regnamespace('nod_admin_private') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.events'::regclass
       AND attname IN ('location_id','event_type','version','registration_opens_at','registration_closes_at','organizer_notes') AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Existing location/admin model requires separate review; never duplicate';
  END IF;
  FOREACH t IN ARRAY ARRAY['events','ticket_types','orders','order_items','order_holders','payments','tickets','profiles','profile_roles'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=('public.'||t)::regclass
        AND relowner='postgres'::regrole AND relrowsecurity)
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=('public.'||t)::regclass
        AND polcmd <> 'r' AND t <> 'profiles') THEN
      RAISE EXCEPTION 'Trusted table owner and existing read-only RLS required';
    END IF;
  END LOOP;
  -- Existing public event SELECT policy must be exactly the historical published predicate.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid='public.events'::regclass AND polcmd='r')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid='public.events'::regclass
       AND (polcmd <> 'r' OR pg_catalog.pg_get_expr(polqual,polrelid) IS DISTINCT FROM '(status = ''published''::public.event_status)')) THEN
    RAISE EXCEPTION 'Published-only public events RLS source drift';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r AND (rolsuper OR rolbypassrls OR rolcreaterole))
       OR pg_catalog.has_schema_privilege(r,'public','CREATE') THEN
      RAISE EXCEPTION 'Untrusted browser role flags/schema privilege';
    END IF;
    FOREACH t IN ARRAY ARRAY['postgres','service_role','supabase_admin'] LOOP
      IF pg_catalog.pg_has_role(r,t,'MEMBER') THEN RAISE EXCEPTION 'Trusted role membership drift'; END IF;
    END LOOP;
    FOREACH t IN ARRAY ARRAY['id','person_id','active','created_at','updated_at'] LOOP
      IF pg_catalog.has_column_privilege(r,'public.profiles',t,'UPDATE') THEN
        RAISE EXCEPTION 'Protected profile update privilege remains';
      END IF;
    END LOOP;
    IF pg_catalog.has_any_column_privilege(r,'public.profiles','INSERT') THEN
      RAISE EXCEPTION 'Protected profile insert privilege drift';
    END IF;
  END LOOP;
  FOR f IN SELECT p.*, n.nspname FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid=p.pronamespace
    WHERE n.nspname='nod_checkout_private' OR (n.nspname='public' AND p.proname IN
      ('claim_ticket_for_user','create_checkout_draft','cancel_checkout_draft','fulfill_paid_order','fulfill_paid_order_with_email')) LOOP
    IF f.proowner <> 'postgres'::regrole OR NOT COALESCE(f.proconfig @> ARRAY['search_path=""'],false)
       OR (f.proname <> 'claim_ticket_for_user' AND NOT f.prosecdef)
       OR (f.proname = 'claim_ticket_for_user' AND f.prosecdef)
       OR pg_catalog.has_function_privilege('anon',f.oid,'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated',f.oid,'EXECUTE')
       OR (f.nspname='nod_checkout_private' AND pg_catalog.has_function_privilege('service_role',f.oid,'EXECUTE'))
       OR (f.nspname='public' AND NOT pg_catalog.has_function_privilege('service_role',f.oid,'EXECUTE')) THEN
      RAISE EXCEPTION 'A04/A09 owner/configuration/ACL drift';
    END IF;
  END LOOP;
  IF (SELECT pg_catalog.array_agg(enumlabel::text ORDER BY enumsortorder) FROM pg_catalog.pg_enum WHERE enumtypid='public.event_status'::regtype)
       IS DISTINCT FROM ARRAY['draft','published','sold_out','completed','cancelled']
     OR (SELECT pg_catalog.array_agg(enumlabel::text ORDER BY enumsortorder) FROM pg_catalog.pg_enum WHERE enumtypid='public.user_role'::regtype)
       IS DISTINCT FROM ARRAY['owner','admin','finance','editor'] THEN
    RAISE EXCEPTION 'Historical enum drift';
  END IF;
END;
$preconditions$;

LOCK TABLE public.events, public.ticket_types, public.orders, public.order_items,
  public.profiles, public.profile_roles IN ACCESS EXCLUSIVE MODE;
DO $legacy$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events GROUP BY slug HAVING COUNT(*) > 1)
     OR EXISTS (SELECT 1 FROM public.ticket_types GROUP BY event_id HAVING COUNT(*) > 200)
     OR EXISTS (SELECT 1 FROM public.events e JOIN public.ticket_types tt ON tt.event_id=e.id
       GROUP BY e.id,e.capacity HAVING e.capacity IS NOT NULL AND SUM(tt.quantity_available::bigint)>e.capacity) THEN
    RAISE EXCEPTION 'Legacy slug/category/quota conflict; migration does not repair records';
  END IF;
END;
$legacy$;
-- Reuse the historical DB uniqueness guarantee, rather than adding a duplicate slug index.
DO $slug$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a
      ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
    WHERE i.indexrelid=pg_catalog.to_regclass('public.events_slug_key') AND i.indrelid='public.events'::regclass
      AND i.indisunique AND i.indisvalid AND i.indimmediate AND i.indnkeyatts=1 AND a.attname='slug'
      AND i.indpred IS NULL AND i.indexprs IS NULL) THEN
    RAISE EXCEPTION 'Historical immediate events_slug_key uniqueness required';
  END IF;
END;
$slug$;
-- Historical broad ACLs are not application roles. Harden writes, leave SELECT policies intact.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.profile_roles FROM PUBLIC, anon, authenticated;
REVOKE INSERT (profile_id,role,created_at), UPDATE (profile_id,role,created_at), REFERENCES (profile_id,role,created_at)
  ON public.profile_roles FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.events, public.ticket_types FROM PUBLIC, anon, authenticated;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.profiles FROM PUBLIC, anon, authenticated;
CREATE SCHEMA nod_admin_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE public.locations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  name text NOT NULL CHECK (pg_catalog.char_length(name) BETWEEN 1 AND 160),
  address text NOT NULL CHECK (pg_catalog.char_length(address) BETWEEN 1 AND 500),
  city text CHECK (pg_catalog.char_length(city)<=120),
  postal_code text CHECK (pg_catalog.char_length(postal_code)<=32),
  country text CHECK (pg_catalog.char_length(country)<=80),
  description text CHECK (pg_catalog.char_length(description)<=2000),
  map_url text CHECK (pg_catalog.char_length(map_url)<=2048),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);
ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.locations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.locations TO anon, authenticated;
ALTER TABLE public.events
  ADD COLUMN location_id uuid REFERENCES public.locations(id) ON DELETE RESTRICT,
  ADD COLUMN event_type text CHECK (event_type IN ('indoor','outdoor','competition','other')),
  ADD COLUMN registration_opens_at timestamptz,
  ADD COLUMN registration_closes_at timestamptz,
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD CONSTRAINT events_registration_window CHECK
    ((registration_opens_at IS NULL OR registration_closes_at IS NULL OR registration_opens_at < registration_closes_at)
      AND (registration_closes_at IS NULL OR registration_closes_at <= starts_at)
      AND (registration_opens_at IS NULL OR registration_opens_at < starts_at));
ALTER TABLE public.ticket_types ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
CREATE INDEX events_admin_location_idx ON public.events(location_id);
CREATE POLICY locations_published_reference ON public.locations FOR SELECT TO anon, authenticated
  USING (EXISTS (SELECT 1 FROM public.events AS e WHERE e.location_id=locations.id AND e.status = 'published'));
CREATE TABLE nod_admin_private.event_details (
  event_id uuid PRIMARY KEY REFERENCES public.events(id) ON DELETE RESTRICT,
  organizer_notes text CHECK (pg_catalog.char_length(organizer_notes)<=10000)
);
ALTER TABLE nod_admin_private.event_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION nod_admin_private.authorize(p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Unsupported administration transaction';
  END IF;
  PERFORM p.id FROM public.profiles AS p WHERE p.id=p_actor_id AND p.active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Administration forbidden'; END IF;
  PERFORM pr.profile_id FROM public.profile_roles AS pr
    WHERE pr.profile_id=p_actor_id AND pr.role::text IN ('owner','admin') ORDER BY pr.role FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Administration forbidden'; END IF;
  -- Both locks remain held through the outer RPC transaction, including all writes.
END;
$fn$;
CREATE FUNCTION nod_admin_private.page(p_page integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration page';
  END IF;
  RETURN (p_page-1)*20;
END;
$fn$;
CREATE FUNCTION nod_admin_private.event_json(e public.events)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT pg_catalog.jsonb_build_object('id',e.id,'name',e.name,'slug',e.slug,
    'short_description',e.short_description,'description',e.description,'starts_at',e.starts_at,
    'ends_at',e.ends_at,'capacity',e.capacity,'status',e.status,'catering_included',e.catering_included,
    'featured_image_url',e.featured_image_url,'location_id',e.location_id,'event_type',e.event_type,
    'registration_opens_at',e.registration_opens_at,'registration_closes_at',e.registration_closes_at,
    'organizer_notes',(SELECT d.organizer_notes FROM nod_admin_private.event_details d WHERE d.event_id=e.id),
    'version',e.version,'location_name',e.location_name,'location_address',e.location_address);
$fn$;
CREATE FUNCTION nod_admin_private.location_json(l public.locations)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT pg_catalog.jsonb_build_object('id',l.id,'name',l.name,'address',l.address,'city',l.city,
    'postal_code',l.postal_code,'country',l.country,'description',l.description,'map_url',l.map_url,
    'active',l.active,'version',l.version);
$fn$;
CREATE FUNCTION nod_admin_private.ticket_json(t public.ticket_types)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT pg_catalog.jsonb_build_object('id',t.id,'event_id',t.event_id,'name',t.name,'description',t.description,
    'price_cents',t.price_cents,'quantity_available',t.quantity_available,'sales_start',t.sales_start,
    'sales_end',t.sales_end,'active',t.active,'catering_included',t.catering_included,'version',t.version);
$fn$;
CREATE FUNCTION public.nod_admin_access(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  RETURN pg_catalog.jsonb_build_object('authorized',true,'contract','nod-event-admin-v1');
END;
$fn$;
CREATE FUNCTION public.nod_admin_dashboard(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE counts jsonb; events jsonb; at_time timestamptz;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  at_time := pg_catalog.clock_timestamp();
  SELECT pg_catalog.jsonb_build_object('upcoming',COUNT(*) FILTER (WHERE e.starts_at>at_time AND e.status IN ('published','sold_out')),
    'draft',COUNT(*) FILTER (WHERE e.status='draft'),'published',COUNT(*) FILTER (WHERE e.status='published'),
    'completed',COUNT(*) FILTER (WHERE e.status='completed')) INTO counts FROM public.events e;
  SELECT COALESCE(pg_catalog.jsonb_agg(nod_admin_private.event_json(e) ORDER BY e.starts_at,e.id),'[]'::jsonb) INTO events
    FROM (SELECT x.id FROM public.events x ORDER BY x.starts_at,x.id LIMIT 20) q JOIN public.events e ON e.id=q.id;
  RETURN pg_catalog.jsonb_build_object('success',true,'counts',counts,'events',events,'warnings','[]'::jsonb);
END;
$fn$;
CREATE FUNCTION public.nod_admin_events(p_actor_id uuid,p_page integer DEFAULT 1,p_status text DEFAULT 'all')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE off_set integer; result jsonb; more boolean;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  off_set := nod_admin_private.page(p_page);
  IF p_status IS NULL OR p_status NOT IN ('all','draft','published','sold_out','completed','cancelled') THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid event filter';
  END IF;
  WITH rows AS (SELECT e.*,pg_catalog.row_number() OVER (ORDER BY e.starts_at,e.id) AS rn FROM public.events e
    WHERE p_status='all' OR e.status::text=p_status ORDER BY e.starts_at,e.id LIMIT 21 OFFSET off_set)
  SELECT COALESCE(pg_catalog.jsonb_agg(nod_admin_private.event_json(e) ORDER BY r.rn) FILTER (WHERE r.rn<=off_set+20),'[]'::jsonb),COUNT(*)>20
    INTO result,more FROM rows r JOIN public.events e ON e.id=r.id;
  RETURN pg_catalog.jsonb_build_object('success',true,'events',result,'page',p_page,'hasMore',more);
END;
$fn$;
CREATE FUNCTION public.nod_admin_event(p_actor_id uuid,p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; ts jsonb;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  SELECT * INTO e FROM public.events WHERE id=p_event_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Event not found'; END IF;
  IF (SELECT COUNT(*) FROM public.ticket_types WHERE event_id=p_event_id)>200 THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Category bound exceeded';
  END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(nod_admin_private.ticket_json(t) ORDER BY t.id),'[]'::jsonb) INTO ts
    FROM public.ticket_types t WHERE t.event_id=p_event_id;
  RETURN pg_catalog.jsonb_build_object('success',true,'event',nod_admin_private.event_json(e),'ticketTypes',ts);
END;
$fn$;
CREATE FUNCTION public.nod_admin_locations(p_actor_id uuid,p_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE off_set integer; result jsonb; more boolean;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  off_set := nod_admin_private.page(p_page);
  WITH rows AS (SELECT l.id,pg_catalog.row_number() OVER (ORDER BY l.name,l.id) AS rn FROM public.locations l
    ORDER BY l.name,l.id LIMIT 21 OFFSET off_set)
  SELECT COALESCE(pg_catalog.jsonb_agg(nod_admin_private.location_json(l) ORDER BY r.rn) FILTER (WHERE r.rn<=off_set+20),'[]'::jsonb),COUNT(*)>20
    INTO result,more FROM rows r JOIN public.locations l ON l.id=r.id;
  RETURN pg_catalog.jsonb_build_object('success',true,'locations',result,'page',p_page,'hasMore',more);
END;
$fn$;
CREATE FUNCTION public.nod_admin_registrations(p_actor_id uuid,p_event_id uuid,p_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE off_set integer; result jsonb; more boolean;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  off_set := nod_admin_private.page(p_page);
  PERFORM e.id FROM public.events e WHERE e.id=p_event_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Event not found'; END IF;
  WITH rows AS (SELECT pg_catalog.jsonb_build_object('order_number',o.order_number,'category_name',tt.name,
    'quantity',oi.quantity,'order_status',o.status,'inventory_state',o.inventory_state,
    'payment_state',CASE WHEN o.inventory_state='payment_review' THEN 'payment_review'
      WHEN o.status::text='refunded' THEN 'refunded' WHEN o.status::text='paid' THEN 'paid' ELSE 'unpaid' END) AS value,
    pg_catalog.row_number() OVER (ORDER BY o.order_number,tt.id) AS rn
    FROM public.orders o JOIN public.order_items oi ON oi.order_id=o.id JOIN public.ticket_types tt ON tt.id=oi.ticket_type_id
    WHERE o.inventory_event_id=p_event_id ORDER BY o.order_number, tt.id LIMIT 21 OFFSET off_set)
  SELECT COALESCE(pg_catalog.jsonb_agg(value ORDER BY rn) FILTER (WHERE rn<=off_set+20),'[]'::jsonb),COUNT(*)>20
    INTO result,more FROM rows;
  RETURN pg_catalog.jsonb_build_object('success',true,'registrations',result,'page',p_page,'hasMore',more);
END;
$fn$;

CREATE FUNCTION nod_admin_private.object_keys(p_value jsonb,p_keys text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'object'
     OR pg_catalog.octet_length(p_value::text)>131072 THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration payload';
  END IF;
  IF NOT (p_value ?& p_keys) OR (p_value - p_keys) <> '{}'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Unknown or missing administration fields';
  END IF;
END;
$fn$;
CREATE FUNCTION nod_admin_private.checked_value(p_value jsonb,p_kind text,p_limit integer,p_nullable boolean,p_min integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE s text; ts timestamptz;
BEGIN
  IF p_value='null'::jsonb AND p_nullable THEN RETURN p_value; END IF;
  IF p_kind='bool' AND pg_catalog.jsonb_typeof(p_value)='boolean' THEN RETURN p_value; END IF;
  IF p_kind='int' AND pg_catalog.jsonb_typeof(p_value)='number' AND (p_value#>>'{}') ~ '^(0|[1-9][0-9]*)$' THEN
    IF (p_value#>>'{}')::numeric BETWEEN p_min AND 2147483647 THEN RETURN p_value; END IF;
  END IF;
  IF pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'string' OR p_kind IN ('bool','int') THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration field type';
  END IF;
  s := pg_catalog.btrim(p_value#>>'{}');
  IF pg_catalog.char_length(p_value#>>'{}')>p_limit OR pg_catalog.char_length(s)<p_min
     OR s ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration field bounds';
  END IF;
  IF p_kind='text' THEN RETURN pg_catalog.to_jsonb(s); END IF;
  IF p_kind='slug' AND s ~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RETURN pg_catalog.to_jsonb(s); END IF;
  IF p_kind='status' AND s IN ('draft','published','sold_out','completed','cancelled') THEN RETURN pg_catalog.to_jsonb(s); END IF;
  IF p_kind='event_type' AND s IN ('indoor','outdoor','competition','other') THEN RETURN pg_catalog.to_jsonb(s); END IF;
  IF p_kind='uuid' AND s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN pg_catalog.to_jsonb(s::uuid);
  END IF;
  IF p_kind='time' AND s ~ '^[0-9]{4}-(0[1-9]|1[0-2])-([0-2][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' THEN
    ts := s::timestamptz;
    IF pg_catalog.isfinite(ts) THEN RETURN pg_catalog.to_jsonb(ts); END IF;
  END IF;
  -- Conservative public-safe URLs: no userinfo, query, fragment, whitespace, escapes or secret parameters.
  IF p_kind IN ('image','map') AND s !~ '[[:space:]\\@?#%]' THEN
    IF s ~ '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(/[A-Za-z0-9/_.~-]*)?$'
       AND (p_kind='map' OR s ~* '\.(svg|png|jpe?g|webp|avif)$')
       AND s !~ '(^|/)\.\.?(/|$)' AND s !~ 'https://[^/]+//' THEN
      -- Map saves must also survive the HTTP parseLocationInput/projectAdminLocation
      -- read contract. Admit dotted DNS or canonical IPv4 only: no URL-parser
      -- numeric aliases (short/octal/hex), local suffixes, denied IPv4 or invalid ports.
      -- Reject every xn-- hostname label (even valid ACE); no IDNA decoder here.
      -- This is a lexical public-target check, not DNS resolution / SSRF protection.
      IF p_kind='map' AND (
        s !~* '^https://(([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?|(0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])(\.(0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])){3})(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?(/[A-Za-z0-9/_.~-]*)?$'
        OR s ~* '^https://([a-z0-9-]+\.)*xn--'
        OR s ~* '^https://([^/:]+\.)?(localhost|local|internal|lan|home|arpa)(:|/|$)'
        OR s ~ '^https://(0\.|10\.|127\.|(22[4-9]|2[3-5][0-9])\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)[0-9.]+(:|/|$)'
      ) THEN
        RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration map target';
      END IF;
      RETURN pg_catalog.to_jsonb(s);
    END IF;
    IF p_kind='image' AND s ~* '^/(events|branding|illustrations)/[A-Za-z0-9][A-Za-z0-9/_.-]*\.(svg|png|jpe?g|webp|avif)$'
       AND s !~ '(^|/)\.\.?(/|$)' AND s !~ '//' THEN RETURN pg_catalog.to_jsonb(s); END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration field';
EXCEPTION WHEN invalid_text_representation OR SQLSTATE '22007' OR SQLSTATE '22008' OR SQLSTATE '22009' OR numeric_value_out_of_range THEN
  RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid administration field';
END;
$fn$;
CREATE FUNCTION nod_admin_private.validate_event(p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE specs constant jsonb := '{"name":["text",160,false,1],"slug":["slug",160,false,1],"short_description":["text",500,true,0],"description":["text",20000,true,0],"starts_at":["time",64,false,1],"ends_at":["time",64,true,1],"capacity":["int",0,true,1],"status":["status",20,false,1],"catering_included":["bool",0,false,0],"featured_image_url":["image",2048,true,1],"location_id":["uuid",36,true,1],"event_type":["event_type",20,true,1],"registration_opens_at":["time",64,true,1],"registration_closes_at":["time",64,true,1],"organizer_notes":["text",10000,true,0]}';
  k text; spec jsonb; result jsonb := '{}'::jsonb;
BEGIN
  PERFORM nod_admin_private.object_keys(p_value,ARRAY['name','slug','short_description','description','starts_at','ends_at','capacity','status','catering_included','featured_image_url','location_id','event_type','registration_opens_at','registration_closes_at','organizer_notes']);
  FOR k,spec IN SELECT key,value FROM pg_catalog.jsonb_each(specs) LOOP
    result := result || pg_catalog.jsonb_build_object(k,nod_admin_private.checked_value(p_value->k,spec->>0,(spec->>1)::integer,(spec->>2)::boolean,(spec->>3)::integer));
  END LOOP;
  IF (result->>'ends_at')::timestamptz <= (result->>'starts_at')::timestamptz
     OR (result->>'registration_opens_at')::timestamptz >= (result->>'registration_closes_at')::timestamptz
     OR (result->>'registration_closes_at')::timestamptz > (result->>'starts_at')::timestamptz
     OR (result->>'registration_opens_at')::timestamptz >= (result->>'starts_at')::timestamptz THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid event time window';
  END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION nod_admin_private.validate_location(p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE specs constant jsonb := '{"name":["text",160,false,1],"address":["text",500,false,1],"city":["text",120,true,0],"postal_code":["text",32,true,0],"country":["text",80,true,0],"description":["text",2000,true,0],"map_url":["map",2048,true,1],"active":["bool",0,false,0]}';
 k text; spec jsonb; result jsonb := '{}'::jsonb;
BEGIN
  PERFORM nod_admin_private.object_keys(p_value,ARRAY['name','address','city','postal_code','country','description','map_url','active']);
  FOR k,spec IN SELECT key,value FROM pg_catalog.jsonb_each(specs) LOOP
    result := result || pg_catalog.jsonb_build_object(k,nod_admin_private.checked_value(p_value->k,spec->>0,(spec->>1)::integer,(spec->>2)::boolean,(spec->>3)::integer));
  END LOOP;
  RETURN result;
END;
$fn$;
CREATE FUNCTION nod_admin_private.validate_ticket(p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE specs constant jsonb := '{"name":["text",160,false,1],"description":["text",2000,true,0],"price_cents":["int",0,false,0],"quantity_available":["int",0,true,0],"sales_start":["time",64,true,1],"sales_end":["time",64,true,1],"active":["bool",0,false,0],"catering_included":["bool",0,false,0]}';
 k text; spec jsonb; result jsonb := '{}'::jsonb;
BEGIN
  PERFORM nod_admin_private.object_keys(p_value,ARRAY['name','description','price_cents','quantity_available','sales_start','sales_end','active','catering_included']);
  FOR k,spec IN SELECT key,value FROM pg_catalog.jsonb_each(specs) LOOP
    result := result || pg_catalog.jsonb_build_object(k,nod_admin_private.checked_value(p_value->k,spec->>0,(spec->>1)::integer,(spec->>2)::boolean,(spec->>3)::integer));
  END LOOP;
  IF (result->>'sales_start')::timestamptz >= (result->>'sales_end')::timestamptz THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid category time window';
  END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION nod_admin_private.lock_event(p_event_id uuid)
RETURNS public.events LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id=p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Event not found'; END IF;
  PERFORM tt.id FROM public.ticket_types tt WHERE tt.event_id=p_event_id ORDER BY tt.id FOR UPDATE;
  -- No orders are modified or locked here: A09 writers must first own this same event/category barrier.
  RETURN e;
END;
$fn$;
CREATE FUNCTION nod_admin_private.check_capacity(p_event_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_at timestamptz; cap integer; used bigint; quotas bigint;
BEGIN
  v_at := pg_catalog.clock_timestamp(); -- sampled AFTER event and sorted-category locks
  SELECT e.capacity INTO cap FROM public.events e WHERE e.id=p_event_id;
  SELECT COALESCE(SUM(tt.quantity_available::bigint),0) INTO quotas FROM public.ticket_types tt WHERE tt.event_id=p_event_id;
  SELECT COALESCE(SUM(oi.quantity::bigint),0) INTO used FROM public.orders o JOIN public.order_items oi ON oi.order_id=o.id
    WHERE o.inventory_event_id=p_event_id AND (o.inventory_state = 'committed'
      OR (o.inventory_state = 'reserved' AND o.expires_at > v_at));
  IF cap IS NOT NULL AND (cap<1 OR quotas>cap OR used>cap) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Event capacity conflict';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ticket_types tt WHERE tt.event_id=p_event_id AND tt.quantity_available IS NOT NULL
    AND tt.quantity_available < (SELECT COALESCE(SUM(oi.quantity::bigint),0) FROM public.orders o JOIN public.order_items oi ON oi.order_id=o.id
      WHERE oi.ticket_type_id=tt.id AND (o.inventory_state = 'committed'
        OR (o.inventory_state = 'reserved' AND o.expires_at > v_at)))) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Category capacity conflict';
  END IF;
END;
$fn$;
CREATE FUNCTION nod_admin_private.check_publication(p_event_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_at timestamptz; l public.locations%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id=p_event_id;
  IF e.status NOT IN ('published','sold_out') THEN RETURN; END IF;
  SELECT * INTO l FROM public.locations WHERE id=e.location_id FOR SHARE;
  v_at := pg_catalog.clock_timestamp();
  IF e.starts_at<=v_at OR e.ends_at IS NULL OR e.ends_at<=e.starts_at
    OR e.description IS NULL OR pg_catalog.btrim(e.description)=''
    OR l.id IS NULL OR NOT l.active
    OR NOT EXISTS (SELECT 1 FROM public.ticket_types tt WHERE tt.event_id=p_event_id AND tt.active
      AND (tt.quantity_available IS NULL OR tt.quantity_available>0)
      AND (tt.sales_start IS NULL OR tt.sales_start<e.starts_at)
      AND (tt.sales_end IS NULL OR tt.sales_end>v_at)
      AND (tt.sales_start IS NULL OR tt.sales_end IS NULL OR tt.sales_start<tt.sales_end)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Publication prerequisites not satisfied';
  END IF;
END;
$fn$;

CREATE FUNCTION public.nod_admin_save_event(p_actor_id uuid,p_event_id uuid,p_expected_version integer,p_event jsonb,p_confirm_transition boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE payload jsonb; e public.events%ROWTYPE; old public.events%ROWTYPE; l public.locations%ROWTYPE;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  payload := nod_admin_private.validate_event(p_event);
  SELECT * INTO e FROM pg_catalog.jsonb_populate_record(NULL::public.events,payload-'organizer_notes');
  IF p_confirm_transition IS NULL OR (p_event_id IS NULL AND p_expected_version IS NOT NULL)
     OR (p_event_id IS NOT NULL AND (p_expected_version IS NULL OR p_expected_version<1)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid event version';
  END IF;
  IF p_event_id IS NULL THEN
    IF e.status <> 'draft' THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='New events must be draft'; END IF;
  ELSE
    old := nod_admin_private.lock_event(p_event_id);
    IF old.version<>p_expected_version OR old.version=2147483647 THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Event version conflict';
    END IF;
    IF old.status IN ('completed','cancelled') AND e.status<>old.status THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Terminal event transition forbidden';
    END IF;
    IF e.status='sold_out' AND old.status NOT IN ('published','sold_out') THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Publish before marking an event sold out';
    END IF;
    IF e.status<>old.status AND (old.status='published' OR e.status IN ('completed','cancelled')) AND NOT p_confirm_transition THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Explicit event transition confirmation required';
    END IF;
  END IF;
  IF e.status='completed' AND (e.ends_at IS NULL OR e.ends_at>pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Only past events can be completed';
  END IF;
  -- Event/category locks precede location SHARE. Location writes never take event row locks.
  IF e.location_id IS NOT NULL THEN
    SELECT * INTO l FROM public.locations WHERE id=e.location_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Location not found'; END IF;
  END IF;
  IF p_event_id IS NULL THEN
    INSERT INTO public.events(name,slug,short_description,description,starts_at,ends_at,capacity,status,catering_included,
      featured_image_url,location_id,event_type,registration_opens_at,registration_closes_at,location_name,location_address,created_by)
    VALUES(e.name,e.slug,e.short_description,e.description,e.starts_at,e.ends_at,e.capacity,e.status,e.catering_included,
      e.featured_image_url,e.location_id,e.event_type,e.registration_opens_at,e.registration_closes_at,l.name,l.address,p_actor_id)
    RETURNING * INTO e;
    -- No categories exist for a new draft; its row is owned by this transaction.
  ELSE
    UPDATE public.events AS target SET name=e.name,slug=e.slug,short_description=e.short_description,description=e.description,
      starts_at=e.starts_at,ends_at=e.ends_at,capacity=e.capacity,status=e.status,catering_included=e.catering_included,
      featured_image_url=e.featured_image_url,location_id=e.location_id,event_type=e.event_type,
      registration_opens_at=e.registration_opens_at,registration_closes_at=e.registration_closes_at,
      location_name=CASE WHEN e.location_id IS NULL AND old.location_id IS NULL THEN old.location_name ELSE l.name END,
      location_address=CASE WHEN e.location_id IS NULL AND old.location_id IS NULL THEN old.location_address ELSE l.address END,
      version=target.version+1,updated_at=pg_catalog.clock_timestamp()
      WHERE target.id=p_event_id RETURNING target.* INTO e;
  END IF;
  INSERT INTO nod_admin_private.event_details(event_id,organizer_notes) VALUES(e.id,payload->>'organizer_notes')
    ON CONFLICT (event_id) DO UPDATE SET organizer_notes=EXCLUDED.organizer_notes;
  PERFORM nod_admin_private.check_capacity(e.id);
  PERFORM nod_admin_private.check_publication(e.id);
  RETURN pg_catalog.jsonb_build_object('success',true,'event',nod_admin_private.event_json(e));
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Event slug conflict';
END;
$fn$;
CREATE FUNCTION public.nod_admin_save_location(p_actor_id uuid,p_location_id uuid,p_expected_version integer,p_location jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE payload jsonb; l public.locations%ROWTYPE; old public.locations%ROWTYPE;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  payload := nod_admin_private.validate_location(p_location);
  SELECT * INTO l FROM pg_catalog.jsonb_populate_record(NULL::public.locations,payload);
  IF (p_location_id IS NULL AND p_expected_version IS NOT NULL)
     OR (p_location_id IS NOT NULL AND (p_expected_version IS NULL OR p_expected_version<1)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid location version';
  END IF;
  IF p_location_id IS NULL THEN
    INSERT INTO public.locations(name,address,city,postal_code,country,description,map_url,active)
      VALUES(l.name,l.address,l.city,l.postal_code,l.country,l.description,l.map_url,l.active) RETURNING * INTO l;
  ELSE
    SELECT * INTO old FROM public.locations WHERE id=p_location_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Location not found'; END IF;
    IF old.version<>p_expected_version OR old.version=2147483647 THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Location version conflict';
    END IF;
    IF NOT l.active AND EXISTS (SELECT 1 FROM public.events e WHERE e.location_id=p_location_id AND e.status IN ('published','sold_out')) THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Unpublish referenced events before deactivating location';
    END IF;
    UPDATE public.locations AS target SET name=l.name,address=l.address,city=l.city,postal_code=l.postal_code,
      country=l.country,description=l.description,map_url=l.map_url,active=l.active,version=target.version+1
      WHERE target.id=p_location_id RETURNING target.* INTO l;
  END IF;
  -- Inline event venue snapshots are NOT changed by location edits.
  RETURN pg_catalog.jsonb_build_object('success',true,'location',nod_admin_private.location_json(l));
END;
$fn$;
CREATE FUNCTION public.nod_admin_save_ticket_type(p_actor_id uuid,p_event_id uuid,p_ticket_type_id uuid,p_expected_version integer,p_ticket_type jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE payload jsonb; t public.ticket_types%ROWTYPE; old public.ticket_types%ROWTYPE; e public.events%ROWTYPE;
BEGIN
  PERFORM nod_admin_private.authorize(p_actor_id);
  payload := nod_admin_private.validate_ticket(p_ticket_type);
  SELECT * INTO t FROM pg_catalog.jsonb_populate_record(NULL::public.ticket_types,payload);
  IF (p_ticket_type_id IS NULL AND p_expected_version IS NOT NULL)
     OR (p_ticket_type_id IS NOT NULL AND (p_expected_version IS NULL OR p_expected_version<1)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid category version';
  END IF;
  e := nod_admin_private.lock_event(p_event_id);
  IF e.status IN ('completed','cancelled') THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Terminal event category edit forbidden'; END IF;
  IF p_ticket_type_id IS NULL THEN
    IF (SELECT COUNT(*) FROM public.ticket_types WHERE event_id=p_event_id)>=200 THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Maximum 200 categories per event';
    END IF;
    INSERT INTO public.ticket_types(event_id,name,description,price_cents,quantity_available,sales_start,sales_end,active,catering_included)
      VALUES(p_event_id,t.name,t.description,t.price_cents,t.quantity_available,t.sales_start,t.sales_end,t.active,t.catering_included)
      RETURNING * INTO t;
  ELSE
    SELECT * INTO old FROM public.ticket_types WHERE id=p_ticket_type_id AND event_id=p_event_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Category not found'; END IF;
    IF old.version<>p_expected_version OR old.version=2147483647 THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Category version conflict';
    END IF;
    UPDATE public.ticket_types AS target SET name=t.name,description=t.description,price_cents=t.price_cents,
      quantity_available=t.quantity_available,sales_start=t.sales_start,sales_end=t.sales_end,
      active=t.active,catering_included=t.catering_included,version=target.version+1,updated_at=pg_catalog.clock_timestamp()
      WHERE target.id=p_ticket_type_id AND target.event_id=p_event_id RETURNING target.* INTO t;
  END IF;
  PERFORM nod_admin_private.check_capacity(p_event_id);
  PERFORM nod_admin_private.check_publication(p_event_id);
  RETURN pg_catalog.jsonb_build_object('success',true,'ticketType',nod_admin_private.ticket_json(t));
END;
$fn$;

-- Creation-time default PUBLIC EXECUTE is removed in this same uncommitted transaction.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SCHEMA nod_admin_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_access(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_dashboard(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_events(uuid,integer,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_event(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_locations(uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_registrations(uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_save_event(uuid,uuid,integer,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_save_location(uuid,uuid,integer,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.nod_admin_save_ticket_type(uuid,uuid,uuid,integer,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_access(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_dashboard(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_events(uuid,integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_event(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_locations(uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_registrations(uuid,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_save_event(uuid,uuid,integer,jsonb,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_save_location(uuid,uuid,integer,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.nod_admin_save_ticket_type(uuid,uuid,uuid,integer,jsonb) TO service_role;
DO $verify$
DECLARE f record; r text; t text;
BEGIN
  FOR f IN SELECT p.*,n.nspname FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='nod_admin_private' OR (n.nspname='public' AND p.proname LIKE 'nod_admin_%') LOOP
    IF f.proowner<>'postgres'::regrole OR NOT f.prosecdef OR NOT COALESCE(f.proconfig @> ARRAY['search_path=""'],false) THEN
      RAISE EXCEPTION 'Administration owner/security configuration failed';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(f.proacl,pg_catalog.acldefault('f',f.proowner))) a
      WHERE a.privilege_type='EXECUTE' AND (a.grantee=0 OR
        (f.nspname='public' AND a.grantee NOT IN ('postgres'::regrole,'service_role'::regrole)) OR
        (f.nspname='nod_admin_private' AND a.grantee<>'postgres'::regrole))) THEN
      RAISE EXCEPTION 'Unexpected function default ACL/PUBLIC execution';
    END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF pg_catalog.has_function_privilege(r,f.oid,'EXECUTE') THEN RAISE EXCEPTION 'Browser execution remains'; END IF;
    END LOOP;
    IF (f.nspname='nod_admin_private' AND pg_catalog.has_function_privilege('service_role',f.oid,'EXECUTE'))
       OR (f.nspname='public' AND NOT pg_catalog.has_function_privilege('service_role',f.oid,'EXECUTE')) THEN
      RAISE EXCEPTION 'Service execution boundary failed';
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF pg_catalog.has_any_column_privilege(r,'public.profile_roles','INSERT')
       OR pg_catalog.has_any_column_privilege(r,'public.profile_roles','UPDATE')
       OR pg_catalog.has_table_privilege(r,'public.profile_roles','DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR pg_catalog.has_table_privilege(r,'public.profiles','DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Inherited protected profile/role writes remain';
    END IF;
    FOREACH t IN ARRAY ARRAY['events','ticket_types','locations'] LOOP
      IF pg_catalog.has_any_column_privilege(r,('public.'||t)::regclass,'INSERT')
         OR pg_catalog.has_any_column_privilege(r,('public.'||t)::regclass,'UPDATE')
         OR pg_catalog.has_table_privilege(r,('public.'||t)::regclass,'DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
        RAISE EXCEPTION 'Inherited browser administration table writes remain';
      END IF;
    END LOOP;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF pg_catalog.has_schema_privilege(r,'nod_admin_private','USAGE,CREATE')
       OR pg_catalog.has_table_privilege(r,'nod_admin_private.event_details','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Private event metadata exposure';
    END IF;
  END LOOP;
END;
$verify$;
COMMIT;
