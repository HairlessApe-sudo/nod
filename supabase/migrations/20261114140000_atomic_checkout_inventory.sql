-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- A09 LOCAL-ONLY PROPOSAL. PostgreSQL 17 compilation/concurrency UNVERIFIED.
-- Do not apply automatically. See docs/atomic-checkout-sql.txt for approval gates.
-- No secret is installed here: the HTTP server supplies scoped HMAC digests.
BEGIN;

DO $preconditions$
DECLARE
  v_role text;
  v_proc oid;
BEGIN
  IF current_user <> 'postgres' OR pg_catalog.current_setting('server_version_num')::integer < 170000 THEN
    RAISE EXCEPTION 'Trusted PostgreSQL 17 migration owner required.';
  END IF;
  -- Historical browser RLS remains unchanged. Any writer-policy drift needs a
  -- separate review rather than relying on table grants to protect new columns.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class AS c
      WHERE c.oid IN ('public.events'::regclass,'public.ticket_types'::regclass,
        'public.orders'::regclass,'public.order_items'::regclass,'public.order_holders'::regclass,
        'public.payments'::regclass,'public.tickets'::regclass) AND NOT c.relrowsecurity)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy AS p
       WHERE p.polrelid IN ('public.events'::regclass,'public.ticket_types'::regclass,
         'public.orders'::regclass,'public.order_items'::regclass,'public.order_holders'::regclass,
         'public.payments'::regclass,'public.tickets'::regclass) AND p.polcmd <> 'r') THEN
    RAISE EXCEPTION 'Browser write policy drift or disabled RLS.';
  END IF;
  IF pg_catalog.current_setting('nod.checkout_capacity_semantics', true)
       IS DISTINCT FROM 'quantity_available_is_total'
     OR pg_catalog.current_setting('nod.checkout_legacy_reconciled', true) IS DISTINCT FROM 'attested'
     OR pg_catalog.current_setting('nod.checkout_writers_quiesced', true) IS DISTINCT FROM 'attested' THEN
    RAISE EXCEPTION 'Capacity semantics and legacy reconciliation required; quiesce all writers.';
  END IF;
  -- A04 is intentionally unapplied locally. A09 must stop until approved A04
  -- exists on the isolated target; existence alone does not establish protection.
  v_proc := pg_catalog.to_regprocedure('public.claim_ticket_for_user(uuid,text)');
  IF v_proc IS NULL OR NOT pg_catalog.has_function_privilege('service_role', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION 'Protected A04 claim RPC required.';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
               WHERE r.rolname = v_role AND (r.rolbypassrls OR r.rolsuper))
       OR pg_catalog.has_function_privilege(v_role, v_proc, 'EXECUTE')
       OR pg_catalog.pg_has_role(v_role, 'postgres', 'MEMBER')
       OR pg_catalog.pg_has_role(v_role, 'service_role', 'MEMBER') THEN
      RAISE EXCEPTION 'Protected role boundary required.';
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p WHERE p.oid = v_proc
      AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef
      AND p.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'A04 claim shape drift.';
  END IF;
  -- Fail closed on enum drift; do not invent status labels or translate refunds.
  IF (SELECT COUNT(*) FROM pg_catalog.pg_enum AS e
      WHERE e.enumtypid = 'public.order_status'::regtype
        AND e.enumlabel IN ('pending','paid','refunded')) <> 3
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_enum AS e
       WHERE e.enumtypid = 'public.event_status'::regtype AND e.enumlabel = 'published')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_enum AS e
       WHERE e.enumtypid = 'public.payment_status'::regtype AND e.enumlabel = 'paid') THEN
    RAISE EXCEPTION 'Required historical enum labels missing.';
  END IF;
  -- Canonical pg_get_functiondef digests from schema-only historical catalog;
  -- normalize CR only, not whitespace or source. Drift needs a NEW review.
  IF pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_functiondef(
       'public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb)'::regprocedure), pg_catalog.chr(13), ''))
       <> '7956d89b93df5da9daa7f7160ddc4581'
     OR pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_functiondef(
       'public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer)'::regprocedure), pg_catalog.chr(13), ''))
       <> 'a048543b7248d6f812b20c004e2945da' THEN
    RAISE EXCEPTION 'Historical fulfillment source drift.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p WHERE p.oid IN (
      'public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb)'::regprocedure,
      'public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer)'::regprocedure)
      AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
           OR NOT (p.proconfig @> ARRAY['search_path=""']))) THEN
    RAISE EXCEPTION 'Historical fulfillment owner/configuration drift.';
  END IF;
  -- Identity is omitted by the historical column export. Require the target to
  -- prove it has a generator; never MAX(order_number)+1 or reset a sequence.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
       LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = 'public.orders'::regclass AND a.attname = 'order_number'
         AND (a.attidentity IN ('a','d') OR d.oid IS NOT NULL)) THEN
    RAISE EXCEPTION 'Order number generator precondition failed.';
  END IF;
END;
$preconditions$;

-- Maintenance barrier. All external writers must remain quiesced through cutover.
LOCK TABLE public.events, public.ticket_types, public.orders, public.order_items,
  public.order_holders, public.payments, public.tickets,
  public.ticket_email_batches, public.ticket_email_outbox IN ACCESS EXCLUSIVE MODE;

DO $reconcile$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.orders AS o
    LEFT JOIN public.order_items AS oi ON oi.order_id = o.id
    LEFT JOIN public.ticket_types AS tt ON tt.id = oi.ticket_type_id
    GROUP BY o.id
    HAVING COUNT(oi.id) = 0 OR COUNT(DISTINCT tt.event_id) <> 1
      OR COUNT(tt.id) <> COUNT(oi.id)
      OR SUM(oi.quantity) <> (SELECT COUNT(*) FROM public.order_holders AS h WHERE h.order_id = o.id)
  ) OR EXISTS (
    SELECT 1 FROM public.order_items AS oi
    LEFT JOIN public.order_holders AS h ON h.order_item_id = oi.id AND h.order_id = oi.order_id
    GROUP BY oi.id HAVING COUNT(h.id) <> oi.quantity
  ) OR EXISTS (
    SELECT 1 FROM public.order_holders AS h
    LEFT JOIN public.order_items AS oi ON oi.id = h.order_item_id AND oi.order_id = h.order_id
    WHERE oi.id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.order_items AS oi GROUP BY oi.order_id, oi.ticket_type_id HAVING COUNT(*) > 1
  ) OR EXISTS (
    SELECT 1 FROM public.orders AS o WHERE o.order_number < 1 OR o.order_number > 2147483647
      OR (o.status::text NOT IN ('paid','refunded') AND EXISTS
          (SELECT 1 FROM public.tickets AS t WHERE t.order_id = o.id))
  ) OR EXISTS (
    SELECT 1 FROM public.tickets AS t
    WHERE t.order_item_id IS NULL OR t.order_holder_id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.tickets AS t
    JOIN public.order_items AS oi ON oi.id = t.order_item_id
    JOIN public.ticket_types AS tt ON tt.id = oi.ticket_type_id
    WHERE t.order_id <> oi.order_id OR t.ticket_type_id <> tt.id OR t.event_id <> tt.event_id
  ) OR EXISTS (
    SELECT 1 FROM public.ticket_types AS tt WHERE tt.price_cents < 0 OR tt.quantity_available < 0
      OR (tt.sales_start IS NOT NULL AND tt.sales_end IS NOT NULL AND tt.sales_start >= tt.sales_end)
  ) THEN
    RAISE EXCEPTION 'Legacy reconciliation required: inconsistent orders/items/holders/tickets/stock.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.events AS e JOIN public.ticket_types AS tt ON tt.event_id = e.id
    JOIN public.order_items AS oi ON oi.ticket_type_id = tt.id
    JOIN public.orders AS o ON o.id = oi.order_id AND o.status::text IN ('paid','refunded')
    GROUP BY e.id, e.capacity HAVING e.capacity IS NOT NULL AND SUM(oi.quantity) > e.capacity
  ) OR EXISTS (
    SELECT 1 FROM public.ticket_types AS tt
    JOIN public.order_items AS oi ON oi.ticket_type_id = tt.id
    JOIN public.orders AS o ON o.id = oi.order_id AND o.status::text IN ('paid','refunded')
    GROUP BY tt.id, tt.quantity_available
    HAVING tt.quantity_available IS NOT NULL AND SUM(oi.quantity) > tt.quantity_available
  ) THEN
    RAISE EXCEPTION 'Legacy reconciliation required: committed capacity exceeds attested totals.';
  END IF;
END;
$reconcile$;

CREATE SCHEMA nod_checkout_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.orders
  ADD COLUMN inventory_event_id uuid REFERENCES public.events(id),
  ADD COLUMN inventory_state text,
  ADD COLUMN inventory_review jsonb;
UPDATE public.orders AS o
SET inventory_event_id = (SELECT tt.event_id FROM public.order_items AS oi
                         JOIN public.ticket_types AS tt ON tt.id = oi.ticket_type_id
                         WHERE oi.order_id = o.id LIMIT 1),
    inventory_state = CASE WHEN o.status::text IN ('paid','refunded') THEN 'committed' ELSE 'released' END;
ALTER TABLE public.orders
  ALTER COLUMN inventory_event_id SET NOT NULL,
  ALTER COLUMN inventory_state SET NOT NULL,
  ADD CONSTRAINT orders_inventory_state_check CHECK (inventory_state IN ('reserved','committed','released','payment_review')),
  ADD CONSTRAINT orders_inventory_reservation_check CHECK (inventory_state <> 'reserved' OR expires_at IS NOT NULL),
  ADD CONSTRAINT orders_inventory_review_check CHECK (inventory_review IS NULL OR pg_catalog.jsonb_typeof(inventory_review) = 'object');
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_order_type_unique UNIQUE (order_id, ticket_type_id),
  ADD CONSTRAINT order_items_id_order_unique UNIQUE (id, order_id);
ALTER TABLE public.order_holders
  ADD CONSTRAINT order_holders_item_order_fk FOREIGN KEY (order_item_id, order_id)
    REFERENCES public.order_items(id, order_id);
CREATE INDEX orders_inventory_count_idx ON public.orders(inventory_event_id, inventory_state, expires_at, id);
CREATE INDEX orders_inventory_expiry_idx ON public.orders(expires_at) WHERE inventory_state = 'reserved';
CREATE INDEX order_items_inventory_type_idx ON public.order_items(ticket_type_id, order_id) INCLUDE (quantity);
CREATE INDEX payments_inventory_order_idx ON public.payments(order_id, status);

-- Exactly one new durable entity: no raw key, payload, PII or capability secret.
-- Indefinite tombstones: NO automatic purge. Future purge needs context TTL plus
-- retention to have elapsed, AND an explicitly approved separate change.
CREATE TABLE nod_checkout_private.draft_keys (
  scope_hash text NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  retry_until timestamptz NOT NULL,
  UNIQUE (scope_hash, key_hash),
  CHECK (retry_until = created_at + interval '24 hours')
);
ALTER TABLE nod_checkout_private.draft_keys ENABLE ROW LEVEL SECURITY;
CREATE INDEX draft_keys_order_idx ON nod_checkout_private.draft_keys(order_id);
CREATE INDEX draft_keys_retry_idx ON nod_checkout_private.draft_keys(retry_until);
REVOKE ALL ON ALL TABLES IN SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION nod_checkout_private.checked_text(p_value jsonb, p_limit integer, p_required boolean, p_email boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_text text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  v_text := p_value #>> '{}';
  IF pg_catalog.char_length(v_text) > p_limit OR v_text ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  v_text := pg_catalog.btrim(v_text);
  IF (p_required AND v_text = '') OR (p_email AND v_text <> '' AND v_text !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  RETURN CASE WHEN p_email THEN pg_catalog.lower(v_text) ELSE v_text END;
END;
$fn$;

-- Caller holds event and every event category lock. Counts never use tickets.
CREATE FUNCTION nod_checkout_private.capacity_fits(p_event uuid, p_items jsonb, p_exclude uuid, p_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_capacity integer; v_total bigint; v_used bigint; v_item jsonb; v_limit integer;
BEGIN
  SELECT e.capacity INTO v_capacity FROM public.events AS e WHERE e.id = p_event;
  IF NOT FOUND OR v_capacity < 1 THEN RETURN false; END IF;
  SELECT SUM((i.value->>'quantity')::integer) INTO v_total
    FROM pg_catalog.jsonb_array_elements(p_items) AS i(value);
  SELECT COALESCE(SUM(oi.quantity), 0) INTO v_used
    FROM public.orders AS o JOIN public.order_items AS oi ON oi.order_id = o.id
    WHERE o.inventory_event_id = p_event AND o.id IS DISTINCT FROM p_exclude
      AND (o.inventory_state = 'committed'
           OR (o.inventory_state = 'reserved' AND o.expires_at > p_at));
  IF v_capacity IS NOT NULL AND v_used + v_total > v_capacity THEN RETURN false; END IF;
  FOR v_item IN SELECT i.value FROM pg_catalog.jsonb_array_elements(p_items) AS i(value) LOOP
    SELECT tt.quantity_available INTO v_limit FROM public.ticket_types AS tt
      WHERE tt.id = (v_item->>'ticketTypeId')::uuid AND tt.event_id = p_event;
    IF NOT FOUND OR v_limit < 0 THEN RETURN false; END IF;
    SELECT COALESCE(SUM(oi.quantity), 0) INTO v_used
      FROM public.orders AS o JOIN public.order_items AS oi ON oi.order_id = o.id
      WHERE oi.ticket_type_id = (v_item->>'ticketTypeId')::uuid
        AND o.id IS DISTINCT FROM p_exclude
        AND (o.inventory_state = 'committed'
             OR (o.inventory_state = 'reserved' AND o.expires_at > p_at));
    IF v_limit IS NOT NULL AND v_used + (v_item->>'quantity')::integer > v_limit THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$fn$;

-- Initial nonlocking lookup is ONLY a hint. Recheck after taking all locks.
CREATE FUNCTION nod_checkout_private.lock_order(p_order_id uuid)
RETURNS public.orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_event uuid; v_order public.orders%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Unsupported checkout transaction.';
  END IF;
  SELECT inventory_event_id INTO v_event FROM public.orders WHERE id = p_order_id;
  IF v_event IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  PERFORM e.id FROM public.events AS e WHERE e.id = v_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.'; END IF;
  PERFORM tt.id FROM public.ticket_types AS tt WHERE tt.event_id = v_event ORDER BY tt.id FOR UPDATE;
  SELECT o.* INTO v_order FROM public.orders AS o WHERE o.id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.inventory_event_id IS DISTINCT FROM v_event
     OR NOT EXISTS (SELECT 1 FROM public.order_items AS oi WHERE oi.order_id = p_order_id)
     OR EXISTS (SELECT 1 FROM public.order_items AS oi JOIN public.ticket_types AS tt ON tt.id = oi.ticket_type_id
                WHERE oi.order_id = p_order_id AND tt.event_id <> v_event) THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  RETURN v_order;
END;
$fn$;

CREATE FUNCTION nod_checkout_private.draft_result(p_order uuid, p_replayed boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_order public.orders%ROWTYPE;
BEGIN
  SELECT o.* INTO STRICT v_order FROM public.orders AS o WHERE o.id = p_order;
  IF v_order.order_number < 1 OR v_order.order_number > 2147483647 THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'orderId', v_order.id::text, 'orderNumber', v_order.order_number::integer,
    'subtotalCents', v_order.subtotal_cents, 'totalCents', v_order.total_cents,
    'status', v_order.status::text,
    'reservationState', CASE WHEN v_order.inventory_state = 'reserved' THEN
      CASE WHEN v_order.expires_at > pg_catalog.clock_timestamp() THEN 'active' ELSE 'expired' END
      ELSE v_order.inventory_state END,
    'reservationExpiresAt', v_order.expires_at, 'replayed', p_replayed);
END;
$fn$;

CREATE FUNCTION public.create_checkout_draft(p_scope_hash text, p_key_hash text, p_payload_hash text,
  p_request jsonb, p_reservation_seconds integer DEFAULT 900)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_uuid_pattern constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_event uuid; v_event_row public.events%ROWTYPE; v_item jsonb; v_holder jsonb;
  v_type public.ticket_types%ROWTYPE; v_key nod_checkout_private.draft_keys%ROWTYPE;
  v_order uuid; v_item_id uuid; v_quantity integer := 0; v_q integer; v_pos integer := 0;
  v_subtotal bigint := 0; v_at timestamptz; v_email text; v_phone text; v_i integer;
BEGIN
  -- Locking an unchanged event row does not refresh REPEATABLE READ snapshots.
  -- Reject them rather than trusting a count that can miss a committed rival.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Unsupported checkout transaction.';
  END IF;
  -- The HTTP boundary MUST also bound ORIGINAL body bytes before JSON parsing:
  -- JSONB cannot retain discarded whitespace/duplicate keys from a raw body.
  IF p_request IS NULL OR pg_catalog.octet_length(p_request::text) > 131072
     OR p_scope_hash IS NULL OR p_scope_hash !~ '^[0-9a-f]{64}$'
     OR p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[0-9a-f]{64}$'
     OR p_reservation_seconds IS NULL OR p_reservation_seconds NOT BETWEEN 60 AND 1800 THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_request) IS DISTINCT FROM 'object'
     OR (p_request - ARRAY['eventId','customerEmail','customerPhone','items','holders']) <> '{}'::jsonb
     OR pg_catalog.jsonb_typeof(p_request->'eventId') IS DISTINCT FROM 'string'
     OR (p_request->>'eventId') !~ v_uuid_pattern
     OR pg_catalog.jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_typeof(p_request->'holders') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  IF pg_catalog.jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  v_event := (p_request->>'eventId')::uuid;
  v_email := nod_checkout_private.checked_text(p_request->'customerEmail',254,true,true);
  v_phone := nod_checkout_private.checked_text(p_request->'customerPhone',32,false);
  FOR v_item IN SELECT i.value FROM pg_catalog.jsonb_array_elements(p_request->'items') AS i(value) LOOP
    IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object'
       OR (v_item - ARRAY['ticketTypeId','quantity']) <> '{}'::jsonb
       OR pg_catalog.jsonb_typeof(v_item->'ticketTypeId') IS DISTINCT FROM 'string'
       OR (v_item->>'ticketTypeId') !~ v_uuid_pattern
       OR pg_catalog.jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
       OR (v_item->>'quantity') !~ '^([1-9]|1[0-9]|20)$' THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
    END IF;
    v_quantity := v_quantity + (v_item->>'quantity')::integer;
  END LOOP;
  IF v_quantity > 20 OR pg_catalog.jsonb_array_length(p_request->'holders') <> v_quantity
     OR (SELECT COUNT(DISTINCT (i.value->>'ticketTypeId')::uuid)
         FROM pg_catalog.jsonb_array_elements(p_request->'items') AS i(value))
        <> pg_catalog.jsonb_array_length(p_request->'items') THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
  END IF;
  FOR v_holder IN SELECT h.value FROM pg_catalog.jsonb_array_elements(p_request->'holders') AS h(value) LOOP
    IF pg_catalog.jsonb_typeof(v_holder) IS DISTINCT FROM 'object'
       OR (v_holder - ARRAY['firstName','lastName','email','phone','dietaryRequirements','isPurchaser']) <> '{}'::jsonb
       OR pg_catalog.jsonb_typeof(v_holder->'isPurchaser') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid checkout request.';
    END IF;
    PERFORM nod_checkout_private.checked_text(v_holder->'firstName',128,true);
    PERFORM nod_checkout_private.checked_text(v_holder->'lastName',128,true);
    PERFORM nod_checkout_private.checked_text(v_holder->'email',254,false,true);
    PERFORM nod_checkout_private.checked_text(v_holder->'phone',32,false);
    PERFORM nod_checkout_private.checked_text(v_holder->'dietaryRequirements',1000,false);
  END LOOP;
  -- Hash collision only over-serializes; the exact UNIQUE key remains authoritative.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_scope_hash || p_key_hash, 0));
  SELECT k.* INTO v_key FROM nod_checkout_private.draft_keys AS k
    WHERE k.scope_hash = p_scope_hash AND k.key_hash = p_key_hash;
  IF FOUND THEN
    IF v_key.payload_hash <> p_payload_hash THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD92', MESSAGE = 'Checkout retry conflict.';
    END IF;
    IF pg_catalog.clock_timestamp() >= v_key.retry_until THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD93', MESSAGE = 'Checkout retry expired.';
    END IF;
    PERFORM nod_checkout_private.lock_order(v_key.order_id);
    -- Lock waits must not extend the retry window.
    IF pg_catalog.clock_timestamp() >= v_key.retry_until THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD93', MESSAGE = 'Checkout retry expired.';
    END IF;
    RETURN nod_checkout_private.draft_result(v_key.order_id, true);
  END IF;
  SELECT e.* INTO v_event_row FROM public.events AS e WHERE e.id = v_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.'; END IF;
  PERFORM tt.id FROM public.ticket_types AS tt WHERE tt.event_id = v_event ORDER BY tt.id FOR UPDATE;
  v_at := pg_catalog.clock_timestamp();
  IF v_event_row.status::text <> 'published' OR NOT pg_catalog.isfinite(v_event_row.starts_at) OR v_event_row.starts_at <= v_at
     OR v_event_row.capacity < 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.';
  END IF;
  FOR v_item IN SELECT i.value FROM pg_catalog.jsonb_array_elements(p_request->'items') AS i(value) LOOP
    SELECT tt.* INTO v_type FROM public.ticket_types AS tt
      WHERE tt.id = (v_item->>'ticketTypeId')::uuid AND tt.event_id = v_event;
    IF NOT FOUND OR NOT v_type.active OR v_type.price_cents < 0 OR v_type.quantity_available < 0
       OR (v_type.sales_start IS NOT NULL AND (NOT pg_catalog.isfinite(v_type.sales_start) OR v_type.sales_start > v_at))
       OR (v_type.sales_end IS NOT NULL AND (NOT pg_catalog.isfinite(v_type.sales_end) OR v_type.sales_end <= v_at))
       OR (v_type.sales_start IS NOT NULL AND v_type.sales_end IS NOT NULL AND v_type.sales_start >= v_type.sales_end) THEN
      RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.';
    END IF;
    v_subtotal := v_subtotal + v_type.price_cents::bigint * (v_item->>'quantity')::integer;
  END LOOP;
  IF v_subtotal > 2147483647 OR NOT nod_checkout_private.capacity_fits(v_event,p_request->'items',NULL,v_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.';
  END IF;
  INSERT INTO public.orders(status,currency,subtotal_cents,payment_fee_cents,discount_cents,total_cents,
    customer_email,customer_phone,expires_at,inventory_event_id,inventory_state)
  VALUES ('pending','EUR',v_subtotal::integer,0,0,v_subtotal::integer,v_email,NULLIF(v_phone,''),
    v_at + pg_catalog.make_interval(secs => p_reservation_seconds),v_event,'reserved') RETURNING id INTO v_order;
  -- Preserve request item order for deterministic per-item sequential holders.
  FOR v_item IN SELECT i.value FROM pg_catalog.jsonb_array_elements(p_request->'items') WITH ORDINALITY AS i(value,n) ORDER BY i.n LOOP
    v_q := (v_item->>'quantity')::integer;
    INSERT INTO public.order_items(order_id,ticket_type_id,quantity,unit_price_cents)
      SELECT v_order,tt.id,v_q,tt.price_cents FROM public.ticket_types AS tt
      WHERE tt.id = (v_item->>'ticketTypeId')::uuid RETURNING id INTO v_item_id;
    FOR v_i IN 1..v_q LOOP
      v_holder := p_request->'holders'->v_pos;
      v_pos := v_pos + 1;
      INSERT INTO public.order_holders(order_id,order_item_id,sequence_number,first_name,last_name,email,phone,dietary_requirements,is_purchaser)
      VALUES (v_order,v_item_id,v_pos,
        nod_checkout_private.checked_text(v_holder->'firstName',128,true),
        nod_checkout_private.checked_text(v_holder->'lastName',128,true),
        NULLIF(nod_checkout_private.checked_text(v_holder->'email',254,false,true),''),
        NULLIF(nod_checkout_private.checked_text(v_holder->'phone',32,false),''),
        COALESCE(NULLIF(nod_checkout_private.checked_text(v_holder->'dietaryRequirements',1000,false),''),'No restrictions'),
        (v_holder->>'isPurchaser')::boolean);
    END LOOP;
  END LOOP;
  INSERT INTO nod_checkout_private.draft_keys(scope_hash,key_hash,payload_hash,order_id,created_at,retry_until)
    VALUES(p_scope_hash,p_key_hash,p_payload_hash,v_order,v_at,v_at + interval '24 hours');
  RETURN nod_checkout_private.draft_result(v_order, false);
END;
$fn$;

-- Shared BEFORE-legacy gate. False is an intentional zero-row, committing result,
-- not an exception: externally accepted payment must remain durably reviewable.
CREATE FUNCTION nod_checkout_private.payment_gate(p_order_id uuid,p_provider text,p_provider_payment_id text,
  p_method text,p_amount_cents integer,p_provider_fee_cents integer,p_customer_fee_cents integer,p_paid_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_order public.orders%ROWTYPE; v_payment public.payments%ROWTYPE;
  v_at timestamptz; v_items jsonb; v_reason text; v_payment_id uuid;
BEGIN
  v_order := nod_checkout_private.lock_order(p_order_id);
  v_at := pg_catalog.clock_timestamp();
  IF p_provider IS NULL OR p_provider NOT IN ('development','mollie')
     OR p_provider_payment_id IS NULL OR pg_catalog.btrim(p_provider_payment_id) = ''
     OR pg_catalog.char_length(p_provider_payment_id) > 255 OR p_provider_payment_id ~ '[[:cntrl:]]'
     OR p_amount_cents IS NULL OR p_amount_cents <= 0 OR p_amount_cents <> v_order.total_cents
     OR COALESCE(p_provider_fee_cents,-1) < 0 OR COALESCE(p_customer_fee_cents,-1) < 0
     OR (p_paid_at IS NOT NULL AND NOT pg_catalog.isfinite(p_paid_at))
     OR (p_provider = 'mollie' AND v_order.mollie_payment_id IS NOT NULL
          AND v_order.mollie_payment_id IS DISTINCT FROM p_provider_payment_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid payment request.';
  END IF;
  -- Serialize the global provider-payment-ID uniqueness domain before legacy's
  -- upsert. A payment for another order/provider must never authorize inventory.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payment:' || p_provider_payment_id, 0));
  SELECT p.* INTO v_payment FROM public.payments AS p WHERE p.provider_payment_id = p_provider_payment_id FOR UPDATE;
  IF FOUND AND (v_payment.order_id <> p_order_id OR v_payment.provider <> p_provider
      OR v_payment.amount_cents <> p_amount_cents OR v_payment.status::text = 'refunded') THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid payment request.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payments AS p WHERE p.order_id = p_order_id AND p.status::text = 'paid'
      AND (p.provider_payment_id IS DISTINCT FROM p_provider_payment_id OR p.provider <> p_provider)) THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid payment request.';
  END IF;
  -- All inventory/payment lock waits are over: evaluate expiry at this clock.
  v_at := pg_catalog.clock_timestamp();
  IF v_order.inventory_state = 'payment_review' THEN RETURN false; END IF;
  -- Refund retry never reallocates/releases inventory and never creates tickets.
  IF v_order.inventory_state = 'committed' THEN
    IF v_order.status::text IN ('paid','refunded') THEN RETURN true; END IF;
    -- Unexpected external status edits cannot turn a counted commitment into an
    -- uncounted review state. Preserve allocation and fail for operator review.
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid payment request.';
  END IF;
  IF v_order.status::text NOT IN ('pending','paid')
     OR v_order.inventory_review->>'reason' = 'cancelled' THEN
    v_reason := 'order_not_fulfillable';
  ELSE
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('ticketTypeId',oi.ticket_type_id,'quantity',oi.quantity)
      ORDER BY oi.ticket_type_id) INTO v_items FROM public.order_items AS oi WHERE oi.order_id = p_order_id;
    IF v_order.inventory_state = 'reserved' AND v_order.expires_at > v_at THEN
      -- Own active hold is already counted. Do not reserve it a second time.
      RETURN true;
    END IF;
    -- Includes legacy pending/released orders and expired holds. Exclude own hold
    -- from the authoritative count; no worker or old pending expires_at shortcut.
    IF nod_checkout_private.capacity_fits(v_order.inventory_event_id,v_items,p_order_id,v_at) THEN RETURN true; END IF;
    v_reason := 'capacity_unavailable';
  END IF;
  INSERT INTO public.payments(order_id,provider,method,provider_payment_id,amount_cents,
    provider_fee_cents,customer_fee_cents,status,paid_at,metadata,updated_at)
  VALUES(p_order_id,p_provider,p_method,p_provider_payment_id,p_amount_cents,
    p_provider_fee_cents,p_customer_fee_cents,'paid',COALESCE(p_paid_at,v_at),
    pg_catalog.jsonb_build_object('inventoryReview',true),v_at)
  ON CONFLICT (provider_payment_id) DO UPDATE SET
    status = 'paid', paid_at = COALESCE(public.payments.paid_at,EXCLUDED.paid_at), updated_at = EXCLUDED.updated_at
  WHERE public.payments.order_id = EXCLUDED.order_id AND public.payments.provider = EXCLUDED.provider
    AND public.payments.amount_cents = EXCLUDED.amount_cents
  RETURNING id INTO v_payment_id;
  IF v_payment_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD90', MESSAGE = 'Invalid payment request.';
  END IF;
  UPDATE public.orders AS o SET status = 'paid', inventory_state = 'payment_review',
    paid_at = COALESCE(o.paid_at,p_paid_at,v_at),
    mollie_payment_id = CASE WHEN p_provider = 'mollie' THEN p_provider_payment_id ELSE o.mollie_payment_id END,
    inventory_review = pg_catalog.jsonb_build_object('provider',p_provider,'amountCents',p_amount_cents,
      'reason',v_reason,'recordedAt',v_at,'paidAt',COALESCE(p_paid_at,v_at)), updated_at = v_at
    WHERE o.id = p_order_id;
  RETURN false;
END;
$fn$;

-- Preserve exact historical implementations/OIDs privately, rather than silently
-- rewriting payment, person, claim, or encrypted-outbox behavior. The legacy
-- email function calls public.fulfill_paid_order, which is the NEW base wrapper;
-- base wrapper calls ONLY private legacy base: no recursion.
ALTER FUNCTION public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb) SET SCHEMA nod_checkout_private;
ALTER FUNCTION nod_checkout_private.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb) RENAME TO legacy_fulfill_paid_order;
ALTER FUNCTION public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer) SET SCHEMA nod_checkout_private;
ALTER FUNCTION nod_checkout_private.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer) RENAME TO legacy_fulfill_paid_order_with_email;

CREATE FUNCTION public.fulfill_paid_order(p_order_id uuid,p_provider text,p_provider_payment_id text,p_method text,
  p_amount_cents integer,p_provider_fee_cents integer,p_customer_fee_cents integer,p_payment_metadata jsonb,
  p_paid_at timestamptz,p_claims jsonb)
RETURNS TABLE(ticket_id uuid, ticket_number bigint, event_id uuid, holder_id uuid, holder_email text, dietary_requirements text, status public.ticket_status, order_holder_id uuid, newly_created boolean, claim_token_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT nod_checkout_private.payment_gate(p_order_id,p_provider,p_provider_payment_id,p_method,
      p_amount_cents,p_provider_fee_cents,p_customer_fee_cents,p_paid_at) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.orders AS o WHERE o.id = p_order_id AND o.status::text = 'refunded') THEN
    RETURN QUERY SELECT t.id,t.ticket_number,t.event_id,t.holder_id,t.holder_email,t.dietary_requirements,
      t.status,t.order_holder_id,false,t.claim_token_expires_at FROM public.tickets AS t WHERE t.order_id = p_order_id;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM nod_checkout_private.legacy_fulfill_paid_order(p_order_id,p_provider,p_provider_payment_id,
    p_method,p_amount_cents,p_provider_fee_cents,p_customer_fee_cents,p_payment_metadata,p_paid_at,p_claims);
  UPDATE public.orders SET inventory_state = 'committed', inventory_review = NULL WHERE id = p_order_id;
END;
$fn$;

CREATE FUNCTION public.fulfill_paid_order_with_email(p_order_id uuid,p_provider text,p_provider_payment_id text,p_method text,
  p_amount_cents integer,p_provider_fee_cents integer,p_customer_fee_cents integer,p_payment_metadata jsonb,
  p_paid_at timestamptz,p_claims jsonb,p_encrypted_payload text,p_encryption_key_version integer)
RETURNS TABLE(ticket_id uuid, ticket_number bigint, event_id uuid, holder_id uuid, holder_email text, dietary_requirements text, status public.ticket_status, order_holder_id uuid, newly_created boolean, claim_token_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  -- Gate precedes even the legacy email batch INSERT, not merely ticket creation.
  IF NOT nod_checkout_private.payment_gate(p_order_id,p_provider,p_provider_payment_id,p_method,
      p_amount_cents,p_provider_fee_cents,p_customer_fee_cents,p_paid_at) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.orders AS o WHERE o.id = p_order_id AND o.status::text = 'refunded') THEN
    RETURN QUERY SELECT t.id,t.ticket_number,t.event_id,t.holder_id,t.holder_email,t.dietary_requirements,
      t.status,t.order_holder_id,false,t.claim_token_expires_at FROM public.tickets AS t WHERE t.order_id = p_order_id;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM nod_checkout_private.legacy_fulfill_paid_order_with_email(p_order_id,p_provider,p_provider_payment_id,
    p_method,p_amount_cents,p_provider_fee_cents,p_customer_fee_cents,p_payment_metadata,p_paid_at,p_claims,
    p_encrypted_payload,p_encryption_key_version);
  UPDATE public.orders SET inventory_state = 'committed', inventory_review = NULL WHERE id = p_order_id;
END;
$fn$;

CREATE FUNCTION public.cancel_checkout_draft(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_order public.orders%ROWTYPE;
BEGIN
  v_order := nod_checkout_private.lock_order(p_order_id);
  IF v_order.status <> 'pending' OR v_order.inventory_state NOT IN ('reserved','released')
     OR EXISTS (SELECT 1 FROM public.payments AS p WHERE p.order_id = p_order_id AND p.status::text = 'paid') THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD91', MESSAGE = 'Checkout unavailable.';
  END IF;
  -- No new enum label. Pending status is retained, but the durable cancellation
  -- marker prevents a late payment from silently fulfilling this cancelled order.
  UPDATE public.orders SET inventory_state = 'released',
    inventory_review = pg_catalog.jsonb_build_object('reason','cancelled','recordedAt',pg_catalog.clock_timestamp())
    WHERE id = p_order_id;
  RETURN nod_checkout_private.draft_result(p_order_id,true);
END;
$fn$;

-- Defaults may grant EXECUTE to PUBLIC at creation: revoke every private object,
-- including the moved historical implementations and their old service grants.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA nod_checkout_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_checkout_draft(text,text,text,jsonb,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.cancel_checkout_draft(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_checkout_draft(text,text,text,jsonb,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_checkout_draft(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer) TO service_role;

DO $verify$
DECLARE v_role text; v_proc record;
BEGIN
  FOR v_proc IN SELECT p.oid,p.pronamespace,p.proowner,p.prosecdef,p.proconfig FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'nod_checkout_private'::regnamespace OR p.oid IN (
      'public.create_checkout_draft(text,text,text,jsonb,integer)'::regprocedure,
      'public.cancel_checkout_draft(uuid)'::regprocedure,
      'public.fulfill_paid_order(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb)'::regprocedure,
      'public.fulfill_paid_order_with_email(uuid,text,text,text,integer,integer,integer,jsonb,timestamptz,jsonb,text,integer)'::regprocedure)
  LOOP
    IF v_proc.proowner <> 'postgres'::regrole OR NOT v_proc.prosecdef
       OR NOT (v_proc.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'Checkout function security boundary failed.';
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF pg_catalog.has_function_privilege(v_role,v_proc.oid,'EXECUTE') THEN
        RAISE EXCEPTION 'Browser checkout execution privilege remains.';
      END IF;
    END LOOP;
    IF v_proc.pronamespace = 'nod_checkout_private'::regnamespace
       AND pg_catalog.has_function_privilege('service_role',v_proc.oid,'EXECUTE') THEN
      RAISE EXCEPTION 'Direct service execution of private implementation remains.';
    END IF;
  END LOOP;
  IF pg_catalog.has_schema_privilege('service_role','nod_checkout_private','USAGE')
     OR pg_catalog.has_table_privilege('service_role','nod_checkout_private.draft_keys','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Private idempotency boundary failed.';
  END IF;
END;
$verify$;
COMMIT;
