-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- NOD-13/14/15/16/18 EVENT OPERATIONS. LOCAL PROPOSAL; NOT APPLIED TO HOSTED SUPABASE.
-- Requires A04 (20261113141232), A09 (20261114140000) and A11 (20261114180000).
-- Adds: capability-based staff authorization, private audit log, ticket inventory and
-- order/reconciliation views, participant overview, restricted dietary view, atomic
-- check-in with audited correction, teams/assignments/distribution, schedule management
-- with publication + conflict warnings, games, participant self-service, waitlist.
-- All entry points are SECURITY DEFINER, search_path='', EXECUTE for service_role only;
-- the Next.js server verifies the Supabase user and passes the actor id, and every
-- function re-authorizes that actor against profiles/profile_roles.
BEGIN;
SET LOCAL search_path = '';
DO $pre$
BEGIN
  IF current_user <> 'postgres' OR pg_catalog.current_setting('server_version_num')::integer < 170000 THEN
    RAISE EXCEPTION 'Trusted postgres / PostgreSQL 17 required';
  END IF;
  -- NOD-19 reconciliation: prerequisite proven by A11's effects, not by migration history rows.
  IF pg_catalog.to_regnamespace('nod_admin_private') IS NULL OR pg_catalog.to_regclass('public.locations') IS NULL
     OR pg_catalog.to_regprocedure('nod_admin_private.lock_event(uuid)') IS NULL THEN
    RAISE EXCEPTION 'A11 event administration must be applied first';
  END IF;
  IF pg_catalog.to_regnamespace('nod_ops_private') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.event_schedule'::regclass
       AND attname IN ('published','location') AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Event operations objects already exist; review instead of re-applying';
  END IF;
END $pre$;

CREATE SCHEMA nod_ops_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA nod_ops_private FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- private tables
CREATE TABLE nod_ops_private.audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  actor_id uuid,
  action text NOT NULL CHECK (pg_catalog.char_length(action) BETWEEN 1 AND 80),
  event_id uuid,
  entity text NOT NULL CHECK (pg_catalog.char_length(entity) BETWEEN 1 AND 40),
  entity_id text CHECK (pg_catalog.char_length(entity_id) <= 80),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.octet_length(details::text) <= 4000)
);
CREATE INDEX audit_log_event_idx ON nod_ops_private.audit_log(event_id, recorded_at DESC);
CREATE TABLE nod_ops_private.event_settings (
  event_id uuid PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  require_claim boolean NOT NULL DEFAULT false,
  require_phone boolean NOT NULL DEFAULT false,
  require_dietary_confirmation boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1
);
CREATE TABLE nod_ops_private.ticket_registration (
  ticket_id uuid PRIMARY KEY REFERENCES public.tickets(id) ON DELETE CASCADE,
  dietary_confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE TABLE nod_ops_private.schedule_notes (
  schedule_id uuid PRIMARY KEY REFERENCES public.event_schedule(id) ON DELETE CASCADE,
  notes text NOT NULL CHECK (pg_catalog.char_length(notes) BETWEEN 1 AND 2000)
);
CREATE TABLE nod_ops_private.waitlist (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  ticket_type_id uuid REFERENCES public.ticket_types(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (pg_catalog.char_length(email) BETWEEN 3 AND 254),
  name text NOT NULL CHECK (pg_catalog.char_length(name) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','contacted','converted','withdrawn')),
  note text CHECK (pg_catalog.char_length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE UNIQUE INDEX waitlist_active_unique ON nod_ops_private.waitlist
  (event_id, COALESCE(ticket_type_id, '00000000-0000-0000-0000-000000000000'::uuid), email)
  WHERE status IN ('waiting','contacted');
REVOKE ALL ON ALL TABLES IN SCHEMA nod_ops_private FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE nod_ops_private.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE nod_ops_private.event_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE nod_ops_private.ticket_registration ENABLE ROW LEVEL SECURITY;
ALTER TABLE nod_ops_private.schedule_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE nod_ops_private.waitlist ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- schedule model
-- Existing rows keep their current public visibility (column added with DEFAULT true);
-- new rows default to unpublished drafts.
ALTER TABLE public.event_schedule ADD COLUMN published boolean NOT NULL DEFAULT true;
ALTER TABLE public.event_schedule ALTER COLUMN published SET DEFAULT false;
ALTER TABLE public.event_schedule ADD COLUMN location text CHECK (pg_catalog.char_length(location) <= 120);
ALTER TABLE public.event_schedule ADD COLUMN updated_at timestamptz NOT NULL DEFAULT pg_catalog.now();
CREATE TABLE public.event_schedule_teams (
  schedule_id uuid NOT NULL REFERENCES public.event_schedule(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.event_teams(id) ON DELETE CASCADE,
  PRIMARY KEY (schedule_id, team_id)
);
ALTER TABLE public.event_schedule_teams ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_schedule_teams FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.event_schedule_teams TO anon, authenticated;
GRANT ALL ON TABLE public.event_schedule_teams TO service_role;
DROP POLICY "Public can view published event schedules" ON public.event_schedule;
CREATE POLICY "Public can view published schedule entries" ON public.event_schedule FOR SELECT TO anon, authenticated
  USING (published AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = event_schedule.event_id
    AND e.status IN ('published','sold_out','completed')));
CREATE POLICY "Public can view teams of published schedule entries" ON public.event_schedule_teams FOR SELECT TO anon, authenticated
  USING (EXISTS (SELECT 1 FROM public.event_schedule s JOIN public.events e ON e.id = s.event_id
    WHERE s.id = event_schedule_teams.schedule_id AND s.published AND e.status IN ('published','sold_out','completed')));
CREATE INDEX event_schedule_teams_team_idx ON public.event_schedule_teams(team_id);
-- Team planner: manual/confirmed assignments are locked; automatic proposals stay unlocked until confirmed.
-- Existing assignments are treated as confirmed.
ALTER TABLE public.team_assignments ADD COLUMN locked boolean NOT NULL DEFAULT true;
-- Defence in depth: browser roles never write operational tables (RLS already denies).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.event_schedule, public.event_teams,
  public.team_assignments, public.team_colours, public.games, public.event_games, public.tickets FROM PUBLIC, anon, authenticated;

-- Initial supported team colours (configurable reference data; existing names untouched).
INSERT INTO public.team_colours(name, hex_colour, active, sort_order) VALUES
  ('Red','#D62828',true,10),('Yellow','#F2C14E',true,20),('Blue','#1D4ED8',true,30),('Green','#2A9D47',true,40)
ON CONFLICT (name) DO NOTHING;

-- ---------------------------------------------------------------- authorization + audit
-- Capabilities map onto the EXISTING user_role enum; no roles are added.
--   owner/admin : everything
--   editor      : events.read, inventory.read, participants.read, checkin, teams.manage, schedule.manage, waitlist.read
--   finance     : events.read, inventory.read, orders.read, audit.read
CREATE FUNCTION nod_ops_private.role_allows(p_role text, p_capability text) RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT p_role IN ('owner','admin')
    OR (p_role = 'editor' AND p_capability IN ('events.read','inventory.read','participants.read','checkin','teams.manage','schedule.manage','waitlist.read'))
    OR (p_role = 'finance' AND p_capability IN ('events.read','inventory.read','orders.read','audit.read'));
$fn$;

CREATE FUNCTION nod_ops_private.authorize(p_actor_id uuid, p_capability text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_role text;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Unsupported transaction';
  END IF;
  PERFORM p.id FROM public.profiles AS p WHERE p.id = p_actor_id AND p.active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Forbidden'; END IF;
  SELECT pr.role::text INTO v_role FROM public.profile_roles AS pr
    WHERE pr.profile_id = p_actor_id AND nod_ops_private.role_allows(pr.role::text, p_capability)
    ORDER BY CASE pr.role::text WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END LIMIT 1 FOR SHARE;
  IF v_role IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Forbidden'; END IF;
  PERFORM pg_catalog.set_config('nod.audit_actor', p_actor_id::text, true);
  RETURN v_role;
END $fn$;

CREATE FUNCTION nod_ops_private.audit(p_actor_id uuid, p_action text, p_event_id uuid, p_entity text, p_entity_id text, p_details jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  INSERT INTO nod_ops_private.audit_log(actor_id, action, event_id, entity, entity_id, details)
  VALUES (p_actor_id, p_action, p_event_id, p_entity, p_entity_id, COALESCE(p_details, '{}'::jsonb));
$fn$;

CREATE FUNCTION nod_ops_private.require_event(p_event_id uuid)
RETURNS public.events LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v public.events%ROWTYPE;
BEGIN
  SELECT e.* INTO v FROM public.events AS e WHERE e.id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  RETURN v;
END $fn$;

CREATE FUNCTION nod_ops_private.text_field(p_value jsonb, p_key text, p_max integer, p_required boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v jsonb := p_value -> p_key; t text;
BEGIN
  IF v IS NULL OR pg_catalog.jsonb_typeof(v) = 'null' THEN
    IF p_required THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
    RETURN NULL;
  END IF;
  IF pg_catalog.jsonb_typeof(v) <> 'string' THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  t := pg_catalog.btrim(v #>> '{}');
  IF pg_catalog.char_length(t) > p_max OR t ~ '[[:cntrl:]]' OR (p_required AND t = '') THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  RETURN NULLIF(t, '');
END $fn$;

-- Change history for A11-managed records. A11 RPCs do not set an actor, so those changes
-- are recorded as unattributed; changes made through nod_ops_* functions carry the actor.
CREATE FUNCTION nod_ops_private.audit_event_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_actor uuid := NULLIF(pg_catalog.current_setting('nod.audit_actor', true), '')::uuid; d jsonb := '{}'::jsonb;
BEGIN
  IF TG_TABLE_NAME = 'events' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN d := d || pg_catalog.jsonb_build_object('status', pg_catalog.jsonb_build_array(OLD.status, NEW.status)); END IF;
    IF NEW.capacity IS DISTINCT FROM OLD.capacity THEN d := d || pg_catalog.jsonb_build_object('capacity', pg_catalog.jsonb_build_array(OLD.capacity, NEW.capacity)); END IF;
    IF NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN d := d || '{"rescheduled":true}'::jsonb; END IF;
    IF d <> '{}'::jsonb THEN PERFORM nod_ops_private.audit(v_actor, 'event.changed', NEW.id, 'event', NEW.id::text, d); END IF;
  ELSE
    IF NEW.price_cents IS DISTINCT FROM OLD.price_cents THEN d := d || pg_catalog.jsonb_build_object('price_cents', pg_catalog.jsonb_build_array(OLD.price_cents, NEW.price_cents)); END IF;
    IF NEW.quantity_available IS DISTINCT FROM OLD.quantity_available THEN d := d || pg_catalog.jsonb_build_object('quantity_available', pg_catalog.jsonb_build_array(OLD.quantity_available, NEW.quantity_available)); END IF;
    IF NEW.active IS DISTINCT FROM OLD.active THEN d := d || pg_catalog.jsonb_build_object('active', NEW.active); END IF;
    IF d <> '{}'::jsonb THEN PERFORM nod_ops_private.audit(v_actor, 'ticket_type.changed', NEW.event_id, 'ticket_type', NEW.id::text, d); END IF;
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER events_audit_changes AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION nod_ops_private.audit_event_change();
CREATE TRIGGER ticket_types_audit_changes AFTER UPDATE ON public.ticket_types FOR EACH ROW EXECUTE FUNCTION nod_ops_private.audit_event_change();

-- ---------------------------------------------------------------- inventory (NOD-13)
CREATE FUNCTION public.nod_ops_inventory(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_at timestamptz := pg_catalog.clock_timestamp(); v_types jsonb; v_tot jsonb; v_actions jsonb := '[]'::jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'inventory.read');
  e := nod_ops_private.require_event(p_event_id);
  WITH q AS (
    SELECT oi.ticket_type_id, o.inventory_state, (o.expires_at > v_at) AS live, oi.quantity
    FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.inventory_event_id = p_event_id
  ), per AS (
    SELECT tt.id, tt.name, tt.price_cents, tt.quantity_available, tt.active, tt.sales_start, tt.sales_end, tt.created_at,
      COALESCE(SUM(q.quantity) FILTER (WHERE q.inventory_state = 'committed'), 0)::int AS confirmed,
      COALESCE(SUM(q.quantity) FILTER (WHERE q.inventory_state = 'reserved' AND q.live), 0)::int AS pending,
      COALESCE(SUM(q.quantity) FILTER (WHERE q.inventory_state = 'reserved' AND NOT q.live), 0)::int AS expired_holds,
      COALESCE(SUM(q.quantity) FILTER (WHERE q.inventory_state = 'payment_review'), 0)::int AS in_review,
      (SELECT COUNT(*) FROM public.tickets t WHERE t.ticket_type_id = tt.id AND t.status::text IN ('cancelled','refunded'))::int AS cancelled_tickets,
      (SELECT COUNT(*) FROM public.tickets t WHERE t.ticket_type_id = tt.id AND t.status::text IN ('valid','checked_in'))::int AS issued_tickets
    FROM public.ticket_types tt LEFT JOIN q ON q.ticket_type_id = tt.id
    WHERE tt.event_id = p_event_id GROUP BY tt.id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', id, 'name', name, 'priceCents', price_cents,
      'capacity', quantity_available, 'active', active, 'salesStart', sales_start, 'salesEnd', sales_end,
      'confirmed', confirmed, 'pending', pending, 'expiredHolds', expired_holds, 'inReview', in_review,
      'issuedTickets', issued_tickets, 'cancelledTickets', cancelled_tickets,
      'available', CASE WHEN quantity_available IS NULL THEN NULL ELSE GREATEST(quantity_available - confirmed - pending - in_review, 0) END)
      ORDER BY created_at, id), '[]'::jsonb),
    pg_catalog.jsonb_build_object('confirmed', COALESCE(SUM(confirmed),0), 'pending', COALESCE(SUM(pending),0),
      'expiredHolds', COALESCE(SUM(expired_holds),0), 'inReview', COALESCE(SUM(in_review),0),
      'issuedTickets', COALESCE(SUM(issued_tickets),0), 'cancelledTickets', COALESCE(SUM(cancelled_tickets),0))
  INTO v_types, v_tot FROM per;
  v_tot := v_tot || pg_catalog.jsonb_build_object('capacity', e.capacity, 'available',
    CASE WHEN e.capacity IS NULL THEN NULL
      ELSE GREATEST(e.capacity - (v_tot->>'confirmed')::int - (v_tot->>'pending')::int - (v_tot->>'inReview')::int, 0) END);
  IF (v_tot->>'inReview')::int > 0 THEN
    v_actions := v_actions || '["Paid orders are awaiting reconciliation (payment received, no tickets issued)."]'::jsonb;
  END IF;
  IF e.status::text = 'cancelled' THEN
    IF (v_tot->>'confirmed')::int > 0 THEN
      v_actions := v_actions || '["Event is cancelled but has confirmed paid orders: decide refunds manually with the payment provider and inform ticket holders."]'::jsonb;
    END IF;
    IF (v_tot->>'pending')::int > 0 THEN
      v_actions := v_actions || '["Active checkout reservations exist; they can no longer be turned into tickets and will expire."]'::jsonb;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM nod_ops_private.waitlist w WHERE w.event_id = p_event_id AND w.status = 'waiting') THEN
    v_actions := v_actions || '["Waitlist entries are waiting for manual follow-up."]'::jsonb;
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'eventName', e.name, 'startsAt', e.starts_at, 'eventStatus', e.status, 'ticketTypes', v_types, 'totals', v_tot, 'actions', v_actions);
END $fn$;

-- ---------------------------------------------------------------- orders (NOD-14.9)
CREATE FUNCTION nod_ops_private.order_warnings(p_order public.orders) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE(pg_catalog.jsonb_agg(w), '[]'::jsonb) FROM (
    SELECT 'reconciliation_required' AS w WHERE p_order.inventory_state = 'payment_review'
    UNION ALL SELECT 'paid_without_tickets' WHERE p_order.status::text = 'paid' AND p_order.inventory_state <> 'payment_review'
      AND NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = p_order.id)
    UNION ALL SELECT 'ticket_count_mismatch' WHERE p_order.inventory_state = 'committed'
      AND (SELECT COALESCE(SUM(oi.quantity),0) FROM public.order_items oi WHERE oi.order_id = p_order.id)
          <> (SELECT COUNT(*) FROM public.tickets t WHERE t.order_id = p_order.id)
    UNION ALL SELECT 'event_cancelled_with_payment' WHERE p_order.status::text = 'paid'
      AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_order.inventory_event_id AND e.status::text = 'cancelled')
  ) x;
$fn$;

CREATE FUNCTION public.nod_ops_orders(p_actor_id uuid, p_event_id uuid, p_page integer, p_filter text, p_search text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_rows jsonb; v_num bigint; v_email text;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 OR p_filter IS NULL
     OR p_filter NOT IN ('all','paid','pending','review','cancelled') OR pg_catalog.char_length(COALESCE(p_search,'')) > 254 THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF p_search ~ '^[0-9]{1,10}$' THEN v_num := p_search::bigint;
  ELSIF NULLIF(pg_catalog.btrim(p_search),'') IS NOT NULL THEN v_email := pg_catalog.lower(pg_catalog.btrim(p_search)); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(s.r ORDER BY s.created_at DESC, s.id), '[]'::jsonb) INTO v_rows FROM (
    SELECT o.created_at, o.id, pg_catalog.jsonb_build_object('id', o.id, 'orderNumber', o.order_number, 'eventId', o.inventory_event_id,
      'eventName', e.name, 'purchaserEmail', o.customer_email, 'createdAt', o.created_at,
      'quantity', (SELECT COALESCE(SUM(oi.quantity),0) FROM public.order_items oi WHERE oi.order_id = o.id),
      'totalCents', o.total_cents, 'currency', o.currency, 'status', o.status, 'inventoryState', o.inventory_state,
      'paymentStatus', (SELECT p.status FROM public.payments p WHERE p.order_id = o.id ORDER BY p.created_at DESC LIMIT 1),
      'ticketsIssued', (SELECT COUNT(*) FROM public.tickets t WHERE t.order_id = o.id),
      'cancelled', COALESCE(o.inventory_review->>'reason' = 'cancelled', false),
      'warnings', nod_ops_private.order_warnings(o)) AS r
    FROM public.orders o LEFT JOIN public.events e ON e.id = o.inventory_event_id
    WHERE (p_event_id IS NULL OR o.inventory_event_id = p_event_id)
      AND (v_num IS NULL OR o.order_number = v_num) AND (v_email IS NULL OR pg_catalog.lower(o.customer_email) = v_email)
      AND CASE p_filter WHEN 'paid' THEN o.status::text = 'paid' AND o.inventory_state = 'committed'
        WHEN 'pending' THEN o.status::text = 'pending' AND o.inventory_state = 'reserved'
        WHEN 'review' THEN o.inventory_state = 'payment_review'
        WHEN 'cancelled' THEN o.status::text IN ('cancelled','refunded','expired') OR COALESCE(o.inventory_review->>'reason' = 'cancelled', false)
        ELSE true END
    ORDER BY o.created_at DESC, o.id LIMIT 26 OFFSET (p_page - 1) * 25) s;
  RETURN pg_catalog.jsonb_build_object('success', true, 'page', p_page,
    'hasMore', pg_catalog.jsonb_array_length(v_rows) > 25,
    'orders', CASE WHEN pg_catalog.jsonb_array_length(v_rows) > 25 THEN v_rows - 25 ELSE v_rows END);
END $fn$;

CREATE FUNCTION public.nod_ops_order(p_actor_id uuid, p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE o public.orders%ROWTYPE;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  SELECT x.* INTO o FROM public.orders x WHERE x.id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  RETURN pg_catalog.jsonb_build_object('success', true,
    'order', pg_catalog.jsonb_build_object('id', o.id, 'orderNumber', o.order_number, 'eventId', o.inventory_event_id,
      'eventName', (SELECT e.name FROM public.events e WHERE e.id = o.inventory_event_id),
      'purchaserEmail', o.customer_email, 'purchaserPhone', o.customer_phone, 'createdAt', o.created_at, 'paidAt', o.paid_at,
      'expiresAt', o.expires_at, 'subtotalCents', o.subtotal_cents, 'feeCents', o.payment_fee_cents, 'discountCents', o.discount_cents,
      'totalCents', o.total_cents, 'currency', o.currency, 'status', o.status, 'inventoryState', o.inventory_state,
      'review', CASE WHEN o.inventory_review IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object('reason', o.inventory_review->>'reason',
        'recordedAt', o.inventory_review->>'recordedAt', 'amountCents', o.inventory_review->'amountCents') END,
      'warnings', nod_ops_private.order_warnings(o)),
    'items', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('ticketType', tt.name, 'quantity', oi.quantity,
      'unitPriceCents', oi.unit_price_cents) ORDER BY tt.name), '[]'::jsonb)
      FROM public.order_items oi JOIN public.ticket_types tt ON tt.id = oi.ticket_type_id WHERE oi.order_id = o.id),
    'payments', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('provider', p.provider, 'method', p.method,
      'reference', CASE WHEN p.provider_payment_id IS NULL THEN NULL ELSE '…' || pg_catalog.right(p.provider_payment_id, 6) END,
      'status', p.status, 'amountCents', p.amount_cents, 'paidAt', p.paid_at, 'createdAt', p.created_at) ORDER BY p.created_at), '[]'::jsonb)
      FROM public.payments p WHERE p.order_id = o.id),
    'holders', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('sequence', oh.sequence_number,
      'name', pg_catalog.concat_ws(' ', oh.first_name, oh.last_name), 'isPurchaser', oh.is_purchaser,
      'ticketNumber', t.ticket_number, 'ticketStatus', t.status, 'claimed', t.claimed_at IS NOT NULL, 'checkedIn', t.checked_in_at IS NOT NULL)
      ORDER BY oh.sequence_number), '[]'::jsonb)
      FROM public.order_holders oh LEFT JOIN public.tickets t ON t.order_holder_id = oh.id WHERE oh.order_id = o.id));
END $fn$;

-- ---------------------------------------------------------------- participants (NOD-15)
CREATE FUNCTION nod_ops_private.registration_complete(t public.tickets, s nod_ops_private.event_settings) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT NULLIF(pg_catalog.btrim(COALESCE(t.holder_first_name,'')),'') IS NOT NULL
     AND NULLIF(pg_catalog.btrim(COALESCE(t.holder_last_name,'')),'') IS NOT NULL
     AND (NOT COALESCE(s.require_claim,false) OR t.claimed_at IS NOT NULL)
     AND (NOT COALESCE(s.require_phone,false) OR NULLIF(pg_catalog.btrim(COALESCE(t.holder_phone,'')),'') IS NOT NULL)
     AND (NOT COALESCE(s.require_dietary_confirmation,false) OR EXISTS (SELECT 1 FROM nod_ops_private.ticket_registration r
          WHERE r.ticket_id = t.id AND r.dietary_confirmed_at IS NOT NULL));
$fn$;

CREATE FUNCTION public.nod_ops_participants(p_actor_id uuid, p_event_id uuid, p_page integer, p_filter text, p_search text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_rows jsonb; s nod_ops_private.event_settings%ROWTYPE; v_num bigint; v_name text; v_summary jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'participants.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 OR p_filter IS NULL OR p_filter NOT IN
     ('all','incomplete','unclaimed','checked_in','not_checked_in','unassigned') OR pg_catalog.char_length(COALESCE(p_search,'')) > 120 THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  SELECT x.* INTO s FROM nod_ops_private.event_settings x WHERE x.event_id = p_event_id;
  IF p_search ~ '^[0-9]{1,12}$' THEN v_num := p_search::bigint;
  ELSIF NULLIF(pg_catalog.btrim(p_search),'') IS NOT NULL THEN v_name := pg_catalog.lower(pg_catalog.btrim(p_search)); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(x.r ORDER BY x.ticket_number), '[]'::jsonb) INTO v_rows FROM (
    SELECT t.ticket_number, pg_catalog.jsonb_build_object('ticketId', t.id, 'ticketNumber', t.ticket_number, 'ticketType', tt.name,
      'name', NULLIF(pg_catalog.concat_ws(' ', t.holder_first_name, t.holder_last_name), ''), 'status', t.status,
      'claimed', t.claimed_at IS NOT NULL, 'registrationComplete', nod_ops_private.registration_complete(t, s),
      'checkedInAt', t.checked_in_at, 'teamId', et.id, 'teamName', et.name, 'teamColour', tc.hex_colour, 'teamConfirmed', COALESCE(ta.locked, false)) AS r
    FROM public.tickets t JOIN public.ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN public.team_assignments ta ON ta.ticket_id = t.id AND ta.event_id = t.event_id
      LEFT JOIN public.event_teams et ON et.id = ta.team_id LEFT JOIN public.team_colours tc ON tc.id = et.team_colour_id
    WHERE t.event_id = p_event_id AND t.status::text IN ('valid','checked_in')
      AND (v_num IS NULL OR t.ticket_number = v_num)
      AND (v_name IS NULL OR pg_catalog.strpos(pg_catalog.lower(pg_catalog.concat_ws(' ', t.holder_first_name, t.holder_last_name)), v_name) > 0)
      AND CASE p_filter WHEN 'incomplete' THEN NOT nod_ops_private.registration_complete(t, s)
        WHEN 'unclaimed' THEN t.claimed_at IS NULL WHEN 'checked_in' THEN t.checked_in_at IS NOT NULL
        WHEN 'not_checked_in' THEN t.checked_in_at IS NULL WHEN 'unassigned' THEN ta.id IS NULL ELSE true END
    ORDER BY t.ticket_number LIMIT 51 OFFSET (p_page - 1) * 50) x;
  SELECT pg_catalog.jsonb_build_object('total', COUNT(*), 'incomplete', COUNT(*) FILTER (WHERE NOT nod_ops_private.registration_complete(t, s)),
      'checkedIn', COUNT(*) FILTER (WHERE t.checked_in_at IS NOT NULL), 'unclaimed', COUNT(*) FILTER (WHERE t.claimed_at IS NULL),
      'unassigned', COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.team_assignments ta WHERE ta.ticket_id = t.id)))
    INTO v_summary FROM public.tickets t WHERE t.event_id = p_event_id AND t.status::text IN ('valid','checked_in');
  RETURN pg_catalog.jsonb_build_object('success', true, 'page', p_page, 'hasMore', pg_catalog.jsonb_array_length(v_rows) > 50,
    'participants', CASE WHEN pg_catalog.jsonb_array_length(v_rows) > 50 THEN v_rows - 50 ELSE v_rows END, 'summary', v_summary,
    'settings', pg_catalog.jsonb_build_object('requireClaim', COALESCE(s.require_claim,false), 'requirePhone', COALESCE(s.require_phone,false),
      'requireDietaryConfirmation', COALESCE(s.require_dietary_confirmation,false), 'version', COALESCE(s.version,0)));
END $fn$;

CREATE FUNCTION public.nod_ops_save_event_settings(p_actor_id uuid, p_event_id uuid, p_expected_version integer, p_settings jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v integer;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  IF pg_catalog.jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
     OR (p_settings - ARRAY['requireClaim','requirePhone','requireDietaryConfirmation']) <> '{}'::jsonb
     OR pg_catalog.jsonb_typeof(p_settings->'requireClaim') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_settings->'requirePhone') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_settings->'requireDietaryConfirmation') IS DISTINCT FROM 'boolean'
     OR p_expected_version IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  SELECT s.version INTO v FROM nod_ops_private.event_settings s WHERE s.event_id = p_event_id FOR UPDATE;
  IF COALESCE(v, 0) <> p_expected_version THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict'; END IF;
  INSERT INTO nod_ops_private.event_settings(event_id, require_claim, require_phone, require_dietary_confirmation, version)
  VALUES (p_event_id, (p_settings->>'requireClaim')::boolean, (p_settings->>'requirePhone')::boolean, (p_settings->>'requireDietaryConfirmation')::boolean, 1)
  ON CONFLICT (event_id) DO UPDATE SET require_claim = EXCLUDED.require_claim, require_phone = EXCLUDED.require_phone,
    require_dietary_confirmation = EXCLUDED.require_dietary_confirmation, version = nod_ops_private.event_settings.version + 1
  RETURNING version INTO v;
  PERFORM nod_ops_private.audit(p_actor_id, 'event.registration_settings', p_event_id, 'event', p_event_id::text, p_settings);
  RETURN pg_catalog.jsonb_build_object('success', true, 'version', v);
END $fn$;

-- Dietary requirements: restricted capability, separate view, every access is audited.
CREATE FUNCTION public.nod_ops_dietary(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'dietary.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('ticketNumber', t.ticket_number,
    'name', pg_catalog.concat_ws(' ', t.holder_first_name, t.holder_last_name), 'dietaryRequirements', t.dietary_requirements)
    ORDER BY t.ticket_number), '[]'::jsonb) INTO v
  FROM public.tickets t WHERE t.event_id = p_event_id AND t.status::text IN ('valid','checked_in')
    AND NULLIF(pg_catalog.btrim(COALESCE(t.dietary_requirements,'')),'') IS NOT NULL
    -- Legacy fulfilment stores this default when nothing was entered; it is not a requirement.
    AND pg_catalog.lower(pg_catalog.btrim(t.dietary_requirements)) NOT IN ('no restrictions','none');
  PERFORM nod_ops_private.audit(p_actor_id, 'dietary.viewed', p_event_id, 'event', p_event_id::text,
    pg_catalog.jsonb_build_object('rows', pg_catalog.jsonb_array_length(v)));
  RETURN pg_catalog.jsonb_build_object('success', true, 'entries', v);
END $fn$;

-- ---------------------------------------------------------------- check-in (NOD-15.6)
CREATE FUNCTION nod_ops_private.ticket_card(t public.tickets) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT pg_catalog.jsonb_build_object('ticketId', t.id, 'ticketNumber', t.ticket_number,
    'name', NULLIF(pg_catalog.concat_ws(' ', t.holder_first_name, t.holder_last_name), ''),
    'ticketType', (SELECT tt.name FROM public.ticket_types tt WHERE tt.id = t.ticket_type_id),
    'status', t.status, 'checkedInAt', t.checked_in_at,
    'team', (SELECT et.name FROM public.team_assignments ta JOIN public.event_teams et ON et.id = ta.team_id WHERE ta.ticket_id = t.id));
$fn$;

-- Reference: ticket number, QR token UUID, or "NOD1:<uuid>" QR payload. Row lock makes concurrent
-- scans of the same ticket serialize: exactly one returns checked_in, the rest already_checked_in.
CREATE FUNCTION public.nod_ops_checkin(p_actor_id uuid, p_event_id uuid, p_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; t public.tickets%ROWTYPE; v_ref text := pg_catalog.btrim(COALESCE(p_reference,''));
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'checkin');
  e := nod_ops_private.require_event(p_event_id);
  IF v_ref ~* '^NOD1:' THEN v_ref := pg_catalog.substr(v_ref, 6); END IF;
  IF v_ref ~ '^[0-9]{1,12}$' THEN
    SELECT x.* INTO t FROM public.tickets x WHERE x.ticket_number = v_ref::bigint FOR UPDATE;
  ELSIF v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT x.* INTO t FROM public.tickets x WHERE x.qr_token = v_ref::uuid FOR UPDATE;
  ELSE
    RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'not_found');
  END IF;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'not_found'); END IF;
  IF t.event_id <> p_event_id THEN RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'wrong_event'); END IF;
  IF e.status::text NOT IN ('published','sold_out') THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'event_not_active', 'eventStatus', e.status);
  END IF;
  IF t.status::text = 'checked_in' THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'already_checked_in', 'ticket', nod_ops_private.ticket_card(t));
  END IF;
  IF t.status::text <> 'valid' THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'not_valid', 'ticket', nod_ops_private.ticket_card(t));
  END IF;
  UPDATE public.tickets x SET status = 'checked_in', checked_in_at = pg_catalog.clock_timestamp(), checked_in_by = p_actor_id
    WHERE x.id = t.id RETURNING x.* INTO t;
  PERFORM nod_ops_private.audit(p_actor_id, 'ticket.checked_in', p_event_id, 'ticket', t.id::text, '{}'::jsonb);
  RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'checked_in', 'ticket', nod_ops_private.ticket_card(t));
END $fn$;

CREATE FUNCTION public.nod_ops_checkin_undo(p_actor_id uuid, p_ticket_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE; v_reason text := pg_catalog.btrim(COALESCE(p_reason,''));
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'checkin.correct');
  IF pg_catalog.char_length(v_reason) NOT BETWEEN 3 AND 300 OR v_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  SELECT x.* INTO t FROM public.tickets x WHERE x.id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF t.status::text <> 'checked_in' THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict'; END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'ticket.checkin_reverted', t.event_id, 'ticket', t.id::text,
    pg_catalog.jsonb_build_object('reason', v_reason, 'previousCheckedInAt', t.checked_in_at, 'previousCheckedInBy', t.checked_in_by));
  UPDATE public.tickets x SET status = 'valid', checked_in_at = NULL, checked_in_by = NULL WHERE x.id = t.id RETURNING x.* INTO t;
  RETURN pg_catalog.jsonb_build_object('success', true, 'ticket', nod_ops_private.ticket_card(t));
END $fn$;

-- ---------------------------------------------------------------- teams (NOD-16.1/16.2)
CREATE FUNCTION public.nod_ops_teams(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'participants.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  RETURN pg_catalog.jsonb_build_object('success', true,
    'teams', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', et.id, 'name', et.name, 'colourId', tc.id,
        'colourName', tc.name, 'colour', tc.hex_colour, 'size', (SELECT COUNT(*) FROM public.team_assignments ta WHERE ta.team_id = et.id))
        ORDER BY tc.sort_order NULLS LAST, et.name), '[]'::jsonb)
      FROM public.event_teams et LEFT JOIN public.team_colours tc ON tc.id = et.team_colour_id WHERE et.event_id = p_event_id),
    'colours', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', c.id, 'name', c.name, 'colour', c.hex_colour)
        ORDER BY c.sort_order, c.name), '[]'::jsonb) FROM public.team_colours c WHERE c.active),
    'unassigned', (SELECT COUNT(*) FROM public.tickets t WHERE t.event_id = p_event_id AND t.status::text IN ('valid','checked_in')
      AND NOT EXISTS (SELECT 1 FROM public.team_assignments ta WHERE ta.ticket_id = t.id)));
END $fn$;

CREATE FUNCTION public.nod_ops_save_team(p_actor_id uuid, p_event_id uuid, p_team_id uuid, p_name text, p_colour_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_name text := pg_catalog.btrim(COALESCE(p_name,'')); v_id uuid;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  IF pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 60 OR v_name ~ '[[:cntrl:]]'
     OR (p_colour_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.team_colours c WHERE c.id = p_colour_id AND c.active)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_teams et WHERE et.event_id = p_event_id AND pg_catalog.lower(et.name) = pg_catalog.lower(v_name)
      AND et.id IS DISTINCT FROM p_team_id) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
  END IF;
  IF p_team_id IS NULL THEN
    INSERT INTO public.event_teams(event_id, name, team_colour_id) VALUES (p_event_id, v_name, p_colour_id) RETURNING id INTO v_id;
  ELSE
    UPDATE public.event_teams et SET name = v_name, team_colour_id = p_colour_id WHERE et.id = p_team_id AND et.event_id = p_event_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  END IF;
  PERFORM nod_ops_private.audit(p_actor_id, CASE WHEN p_team_id IS NULL THEN 'team.created' ELSE 'team.updated' END, p_event_id, 'team', v_id::text,
    pg_catalog.jsonb_build_object('name', v_name));
  RETURN pg_catalog.jsonb_build_object('success', true, 'teamId', v_id);
END $fn$;

CREATE FUNCTION public.nod_ops_delete_team(p_actor_id uuid, p_event_id uuid, p_team_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  IF EXISTS (SELECT 1 FROM public.team_assignments ta WHERE ta.team_id = p_team_id)
     OR EXISTS (SELECT 1 FROM public.event_schedule_teams st WHERE st.team_id = p_team_id) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
  END IF;
  DELETE FROM public.event_teams et WHERE et.id = p_team_id AND et.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'team.deleted', p_event_id, 'team', p_team_id::text, '{}'::jsonb);
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- p_team_id NULL removes the assignment. One active assignment per ticket per event (existing unique key).
CREATE FUNCTION public.nod_ops_assign_team(p_actor_id uuid, p_event_id uuid, p_ticket_id uuid, p_team_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_prev uuid;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  PERFORM 1 FROM public.tickets t WHERE t.id = p_ticket_id AND t.event_id = p_event_id AND t.status::text IN ('valid','checked_in') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF p_team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.event_teams et WHERE et.id = p_team_id AND et.event_id = p_event_id) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  SELECT ta.team_id INTO v_prev FROM public.team_assignments ta WHERE ta.event_id = p_event_id AND ta.ticket_id = p_ticket_id;
  IF p_team_id IS NULL THEN
    DELETE FROM public.team_assignments ta WHERE ta.event_id = p_event_id AND ta.ticket_id = p_ticket_id;
  ELSE
    INSERT INTO public.team_assignments(event_id, ticket_id, team_id) VALUES (p_event_id, p_ticket_id, p_team_id)
    ON CONFLICT (event_id, ticket_id) DO UPDATE SET team_id = EXCLUDED.team_id, locked = true, assigned_at = pg_catalog.now();
  END IF;
  IF v_prev IS DISTINCT FROM p_team_id THEN
    PERFORM nod_ops_private.audit(p_actor_id, 'participant.team_changed', p_event_id, 'ticket', p_ticket_id::text,
      pg_catalog.jsonb_build_object('from', v_prev, 'to', p_team_id));
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- Preview (p_apply=false) or apply a balanced distribution of UNASSIGNED participants into the
-- currently smallest teams. Existing assignments are never changed. Applying requires echoing the
-- previewed unassigned count, so a stale preview is rejected rather than applied blindly.
CREATE FUNCTION public.nod_ops_distribute_teams(p_actor_id uuid, p_event_id uuid, p_apply boolean, p_expected_unassigned integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_teams uuid[]; v_sizes integer[]; v_plan jsonb := '[]'::jsonb; r record; i integer; best integer; v_count integer := 0;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  SELECT pg_catalog.array_agg(et.id ORDER BY et.name),
         pg_catalog.array_agg((SELECT COUNT(*)::int FROM public.team_assignments ta WHERE ta.team_id = et.id) ORDER BY et.name)
    INTO v_teams, v_sizes FROM public.event_teams et WHERE et.event_id = p_event_id;
  IF v_teams IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  FOR r IN SELECT t.id, t.ticket_number FROM public.tickets t WHERE t.event_id = p_event_id AND t.status::text IN ('valid','checked_in')
      AND NOT EXISTS (SELECT 1 FROM public.team_assignments ta WHERE ta.ticket_id = t.id) ORDER BY t.ticket_number FOR UPDATE OF t LOOP
    best := 1;
    FOR i IN 2..pg_catalog.array_length(v_teams, 1) LOOP IF v_sizes[i] < v_sizes[best] THEN best := i; END IF; END LOOP;
    v_sizes[best] := v_sizes[best] + 1; v_count := v_count + 1;
    v_plan := v_plan || pg_catalog.jsonb_build_object('ticketId', r.id, 'ticketNumber', r.ticket_number, 'teamId', v_teams[best]);
  END LOOP;
  IF COALESCE(p_apply, false) THEN
    IF p_expected_unassigned IS DISTINCT FROM v_count THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict'; END IF;
    INSERT INTO public.team_assignments(event_id, ticket_id, team_id, locked)
      SELECT p_event_id, (x->>'ticketId')::uuid, (x->>'teamId')::uuid, false FROM pg_catalog.jsonb_array_elements(v_plan) x;
    PERFORM nod_ops_private.audit(p_actor_id, 'teams.distributed', p_event_id, 'event', p_event_id::text, pg_catalog.jsonb_build_object('assigned', v_count));
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'applied', COALESCE(p_apply,false), 'unassigned', v_count, 'plan', v_plan,
    'resultingSizes', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('teamId', v_teams[k], 'size', v_sizes[k]))
      FROM pg_catalog.generate_subscripts(v_teams, 1) AS k));
END $fn$;

-- ---------------------------------------------------------------- games + schedule (NOD-16.3/16.4)
CREATE FUNCTION public.nod_ops_games(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  RETURN pg_catalog.jsonb_build_object('success', true,
    'games', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', g.id, 'name', g.name, 'shortDescription', g.short_description,
      'rules', g.rules, 'durationMinutes', g.estimated_duration_minutes, 'minPlayers', g.minimum_players, 'maxPlayers', g.maximum_players,
      'active', g.active, 'linked', EXISTS (SELECT 1 FROM public.event_games eg WHERE eg.event_id = p_event_id AND eg.game_id = g.id)) ORDER BY g.name), '[]'::jsonb)
      FROM public.games g));
END $fn$;

CREATE FUNCTION public.nod_ops_save_game(p_actor_id uuid, p_game_id uuid, p_game jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_name text; v_slug text; v_desc text; v_rules text; v_dur integer; v_id uuid;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.manage');
  IF pg_catalog.jsonb_typeof(p_game) IS DISTINCT FROM 'object' OR (p_game - ARRAY['name','shortDescription','rules','durationMinutes']) <> '{}'::jsonb
     OR (p_game ? 'durationMinutes' AND pg_catalog.jsonb_typeof(p_game->'durationMinutes') NOT IN ('number','null')) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  v_name := nod_ops_private.text_field(p_game, 'name', 80, true);
  v_desc := nod_ops_private.text_field(p_game, 'shortDescription', 300, false);
  v_rules := nod_ops_private.text_field(p_game, 'rules', 4000, false);
  IF pg_catalog.jsonb_typeof(p_game->'durationMinutes') = 'number' THEN
    IF (p_game->>'durationMinutes') !~ '^[1-9][0-9]{0,2}$' THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
    v_dur := (p_game->>'durationMinutes')::integer;
  END IF;
  v_slug := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(v_name), '[^a-z0-9]+', '-', 'g'), '-');
  IF v_slug = '' THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  IF EXISTS (SELECT 1 FROM public.games g WHERE (pg_catalog.lower(g.name) = pg_catalog.lower(v_name) OR g.slug = v_slug) AND g.id IS DISTINCT FROM p_game_id) THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
  END IF;
  IF p_game_id IS NULL THEN
    INSERT INTO public.games(name, slug, short_description, rules, estimated_duration_minutes, active)
    VALUES (v_name, v_slug, v_desc, v_rules, v_dur, true) RETURNING id INTO v_id;
  ELSE
    UPDATE public.games g SET name = v_name, short_description = v_desc, rules = v_rules, estimated_duration_minutes = v_dur
      WHERE g.id = p_game_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'game.saved', NULL, 'game', v_id::text, pg_catalog.jsonb_build_object('name', v_name));
  RETURN pg_catalog.jsonb_build_object('success', true, 'gameId', v_id);
END $fn$;

CREATE FUNCTION public.nod_ops_link_game(p_actor_id uuid, p_event_id uuid, p_game_id uuid, p_linked boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'schedule.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  IF NOT EXISTS (SELECT 1 FROM public.games g WHERE g.id = p_game_id) OR p_linked IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF p_linked THEN
    INSERT INTO public.event_games(event_id, game_id, sort_order) VALUES (p_event_id, p_game_id,
      (SELECT COALESCE(MAX(eg.sort_order),0)+10 FROM public.event_games eg WHERE eg.event_id = p_event_id)) ON CONFLICT (event_id, game_id) DO NOTHING;
  ELSE
    IF EXISTS (SELECT 1 FROM public.event_schedule s WHERE s.event_id = p_event_id AND s.game_id = p_game_id) THEN
      RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
    END IF;
    DELETE FROM public.event_games eg WHERE eg.event_id = p_event_id AND eg.game_id = p_game_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- Overlaps sharing a team or the same (case-insensitive) location. Reported, never auto-resolved.
CREATE FUNCTION nod_ops_private.schedule_conflicts(p_event_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object('a', LEAST(a.id, b.id), 'b', GREATEST(a.id, b.id), 'kind', k.kind)), '[]'::jsonb)
  FROM public.event_schedule a JOIN public.event_schedule b ON a.event_id = b.event_id AND a.id <> b.id
    AND a.starts_at < COALESCE(b.ends_at, b.starts_at + interval '1 minute') AND b.starts_at < COALESCE(a.ends_at, a.starts_at + interval '1 minute')
  CROSS JOIN LATERAL (
    SELECT 'team' AS kind WHERE EXISTS (SELECT 1 FROM public.event_schedule_teams x JOIN public.event_schedule_teams y ON x.team_id = y.team_id
      WHERE x.schedule_id = a.id AND y.schedule_id = b.id)
    UNION ALL SELECT 'location' WHERE a.location IS NOT NULL AND pg_catalog.lower(a.location) = pg_catalog.lower(b.location)
  ) k WHERE a.event_id = p_event_id;
$fn$;

CREATE FUNCTION public.nod_ops_schedule(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  RETURN pg_catalog.jsonb_build_object('success', true,
    'entries', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'title', s.title, 'description', s.description,
      'startsAt', s.starts_at, 'endsAt', s.ends_at, 'location', s.location, 'gameId', s.game_id, 'published', s.published,
      'notes', (SELECT n.notes FROM nod_ops_private.schedule_notes n WHERE n.schedule_id = s.id),
      'teamIds', (SELECT COALESCE(pg_catalog.jsonb_agg(st.team_id), '[]'::jsonb) FROM public.event_schedule_teams st WHERE st.schedule_id = s.id))
      ORDER BY s.starts_at, s.sort_order, s.title), '[]'::jsonb) FROM public.event_schedule s WHERE s.event_id = p_event_id),
    'conflicts', nod_ops_private.schedule_conflicts(p_event_id));
END $fn$;

CREATE FUNCTION public.nod_ops_save_schedule_entry(p_actor_id uuid, p_event_id uuid, p_entry_id uuid, p_entry jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_title text; v_desc text; v_loc text; v_notes text; v_start timestamptz; v_end timestamptz;
  v_game uuid; v_pub boolean; v_teams uuid[]; v_id uuid; v_conf jsonb;
  c_ts constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$';
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'schedule.manage');
  e := nod_admin_private.lock_event(p_event_id);
  IF pg_catalog.jsonb_typeof(p_entry) IS DISTINCT FROM 'object'
     OR (p_entry - ARRAY['title','description','startsAt','endsAt','location','gameId','teamIds','published','notes']) <> '{}'::jsonb
     OR pg_catalog.jsonb_typeof(p_entry->'startsAt') IS DISTINCT FROM 'string' OR pg_catalog.jsonb_typeof(p_entry->'endsAt') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_entry->'published') IS DISTINCT FROM 'boolean' OR pg_catalog.jsonb_typeof(p_entry->'teamIds') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_entry->'teamIds') > 20
     OR (p_entry->>'startsAt') !~ c_ts OR (p_entry->>'endsAt') !~ c_ts
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_entry->'teamIds') x WHERE pg_catalog.jsonb_typeof(x) <> 'string' OR (x #>> '{}') !~ c_uuid) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  v_title := nod_ops_private.text_field(p_entry, 'title', 120, true);
  v_desc := nod_ops_private.text_field(p_entry, 'description', 1000, false);
  v_loc := nod_ops_private.text_field(p_entry, 'location', 120, false);
  v_notes := nod_ops_private.text_field(p_entry, 'notes', 2000, false);
  BEGIN
    v_start := (p_entry->>'startsAt')::timestamptz; v_end := (p_entry->>'endsAt')::timestamptz;
  EXCEPTION WHEN others THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END;
  v_pub := (p_entry->>'published')::boolean;
  IF v_end <= v_start OR v_end - v_start > interval '24 hours'
     OR v_start < e.starts_at - interval '1 day' OR v_start > COALESCE(e.ends_at, e.starts_at) + interval '1 day' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF pg_catalog.jsonb_typeof(p_entry->'gameId') = 'string' THEN
    IF (p_entry->>'gameId') !~ c_uuid
       OR NOT EXISTS (SELECT 1 FROM public.event_games eg WHERE eg.event_id = p_event_id AND eg.game_id = (p_entry->>'gameId')::uuid) THEN
      RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
    END IF;
    v_game := (p_entry->>'gameId')::uuid;
  ELSIF p_entry ? 'gameId' AND pg_catalog.jsonb_typeof(p_entry->'gameId') <> 'null' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  SELECT pg_catalog.array_agg(DISTINCT (x #>> '{}')::uuid) INTO v_teams FROM pg_catalog.jsonb_array_elements(p_entry->'teamIds') x;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_teams, ARRAY[]::uuid[])) u
      WHERE NOT EXISTS (SELECT 1 FROM public.event_teams et WHERE et.id = u AND et.event_id = p_event_id)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF p_entry_id IS NULL THEN
    INSERT INTO public.event_schedule(event_id, game_id, title, description, starts_at, ends_at, location, published, sort_order)
    VALUES (p_event_id, v_game, v_title, v_desc, v_start, v_end, v_loc, v_pub, 0) RETURNING id INTO v_id;
  ELSE
    UPDATE public.event_schedule s SET game_id = v_game, title = v_title, description = v_desc, starts_at = v_start, ends_at = v_end,
      location = v_loc, published = v_pub, updated_at = pg_catalog.now() WHERE s.id = p_entry_id AND s.event_id = p_event_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
    DELETE FROM public.event_schedule_teams st WHERE st.schedule_id = v_id;
  END IF;
  INSERT INTO public.event_schedule_teams(schedule_id, team_id) SELECT v_id, u FROM pg_catalog.unnest(COALESCE(v_teams, ARRAY[]::uuid[])) u;
  IF v_notes IS NULL THEN DELETE FROM nod_ops_private.schedule_notes n WHERE n.schedule_id = v_id;
  ELSE INSERT INTO nod_ops_private.schedule_notes(schedule_id, notes) VALUES (v_id, v_notes) ON CONFLICT (schedule_id) DO UPDATE SET notes = EXCLUDED.notes; END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(c), '[]'::jsonb) INTO v_conf FROM pg_catalog.jsonb_array_elements(nod_ops_private.schedule_conflicts(p_event_id)) c
    WHERE c->>'a' = v_id::text OR c->>'b' = v_id::text;
  PERFORM nod_ops_private.audit(p_actor_id, 'schedule.saved', p_event_id, 'schedule', v_id::text, pg_catalog.jsonb_build_object('published', v_pub));
  RETURN pg_catalog.jsonb_build_object('success', true, 'entryId', v_id, 'conflicts', v_conf);
END $fn$;

CREATE FUNCTION public.nod_ops_delete_schedule_entry(p_actor_id uuid, p_event_id uuid, p_entry_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'schedule.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  DELETE FROM public.event_schedule s WHERE s.id = p_entry_id AND s.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'schedule.deleted', p_event_id, 'schedule', p_entry_id::text, '{}'::jsonb);
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- ---------------------------------------------------------------- participant self-service (NOD-15.4)
-- A participant owns a ticket when they claimed it, or their profile is linked to the ticket's person.
CREATE FUNCTION nod_ops_private.owned_ticket(p_user_id uuid, p_ticket_id uuid) RETURNS public.tickets
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE;
BEGIN
  SELECT x.* INTO t FROM public.tickets x JOIN public.profiles p ON p.id = p_user_id AND p.active
    WHERE x.id = p_ticket_id AND (x.claimed_by = p_user_id OR (p.person_id IS NOT NULL AND x.holder_id = p.person_id)) FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  RETURN t;
END $fn$;

CREATE FUNCTION public.nod_participant_tickets(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.active) THEN
    RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Forbidden';
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'tickets', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'ticketId', t.id, 'ticketNumber', t.ticket_number, 'status', t.status,
      'qrToken', CASE WHEN t.status::text = 'valid' THEN t.qr_token END,
      'checkedInAt', t.checked_in_at, 'ticketType', tt.name,
      'event', pg_catalog.jsonb_build_object('id', e.id, 'name', e.name, 'slug', e.slug, 'startsAt', e.starts_at, 'endsAt', e.ends_at,
        'status', e.status, 'location', COALESCE(l.name, e.location_name), 'address', COALESCE(l.address, e.location_address)),
      'participant', pg_catalog.jsonb_build_object('firstName', t.holder_first_name, 'lastName', t.holder_last_name,
        'phone', t.holder_phone, 'dietaryRequirements', t.dietary_requirements,
        'dietaryConfirmed', EXISTS (SELECT 1 FROM nod_ops_private.ticket_registration r WHERE r.ticket_id = t.id AND r.dietary_confirmed_at IS NOT NULL)),
      'registrationComplete', nod_ops_private.registration_complete(t, s),
      'requirements', pg_catalog.jsonb_build_object('phone', COALESCE(s.require_phone,false), 'dietaryConfirmation', COALESCE(s.require_dietary_confirmation,false)),
      'editable', t.status::text = 'valid' AND e.status::text IN ('published','sold_out') AND e.starts_at > pg_catalog.now(),
      'team', (SELECT pg_catalog.jsonb_build_object('name', et.name, 'colour', tc.hex_colour, 'colourName', tc.name)
        FROM public.team_assignments ta JOIN public.event_teams et ON et.id = ta.team_id LEFT JOIN public.team_colours tc ON tc.id = et.team_colour_id
        WHERE ta.ticket_id = t.id AND ta.locked),
      'schedule', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('title', sc.title, 'description', sc.description,
          'startsAt', sc.starts_at, 'endsAt', sc.ends_at, 'location', sc.location,
          'forEveryone', NOT EXISTS (SELECT 1 FROM public.event_schedule_teams st WHERE st.schedule_id = sc.id),
          'forMyTeam', EXISTS (SELECT 1 FROM public.event_schedule_teams st JOIN public.team_assignments ta ON ta.team_id = st.team_id
            WHERE st.schedule_id = sc.id AND ta.ticket_id = t.id AND ta.locked)) ORDER BY sc.starts_at, sc.sort_order), '[]'::jsonb)
        FROM public.event_schedule sc WHERE sc.event_id = e.id AND sc.published))
    ORDER BY e.starts_at DESC, t.ticket_number), '[]'::jsonb)
    FROM public.tickets t JOIN public.events e ON e.id = t.event_id JOIN public.ticket_types tt ON tt.id = t.ticket_type_id
      LEFT JOIN public.locations l ON l.id = e.location_id LEFT JOIN nod_ops_private.event_settings s ON s.event_id = e.id
      JOIN public.profiles p ON p.id = p_user_id
    WHERE (t.claimed_by = p_user_id OR (p.person_id IS NOT NULL AND t.holder_id = p.person_id))
      AND t.status::text IN ('valid','checked_in')));
END $fn$;

CREATE FUNCTION public.nod_participant_update(p_user_id uuid, p_ticket_id uuid, p_fields jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE; e public.events%ROWTYPE; v_first text; v_last text; v_phone text; v_diet text; v_confirm boolean;
BEGIN
  t := nod_ops_private.owned_ticket(p_user_id, p_ticket_id);
  SELECT x.* INTO e FROM public.events x WHERE x.id = t.event_id;
  IF t.status::text <> 'valid' OR e.status::text NOT IN ('published','sold_out') OR e.starts_at <= pg_catalog.now() THEN
    RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
  END IF;
  IF pg_catalog.jsonb_typeof(p_fields) IS DISTINCT FROM 'object'
     OR (p_fields - ARRAY['firstName','lastName','phone','dietaryRequirements','dietaryConfirmed']) <> '{}'::jsonb
     OR pg_catalog.jsonb_typeof(p_fields->'dietaryConfirmed') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  v_first := nod_ops_private.text_field(p_fields, 'firstName', 128, true);
  v_last := nod_ops_private.text_field(p_fields, 'lastName', 128, true);
  v_phone := nod_ops_private.text_field(p_fields, 'phone', 32, false);
  v_diet := nod_ops_private.text_field(p_fields, 'dietaryRequirements', 500, false);
  v_confirm := (p_fields->>'dietaryConfirmed')::boolean;
  IF v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 ()-]{6,32}$' THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  UPDATE public.tickets x SET holder_first_name = v_first, holder_last_name = v_last, holder_phone = v_phone,
    dietary_requirements = COALESCE(v_diet, '')  -- column is NOT NULL in the hosted schema
    WHERE x.id = t.id;
  INSERT INTO nod_ops_private.ticket_registration(ticket_id, dietary_confirmed_at, updated_at)
  VALUES (t.id, CASE WHEN v_confirm THEN pg_catalog.clock_timestamp() END, pg_catalog.clock_timestamp())
  ON CONFLICT (ticket_id) DO UPDATE SET dietary_confirmed_at = CASE WHEN v_confirm
      THEN COALESCE(nod_ops_private.ticket_registration.dietary_confirmed_at, EXCLUDED.dietary_confirmed_at) END, updated_at = EXCLUDED.updated_at;
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- ---------------------------------------------------------------- waitlist (NOD-13.6)
CREATE FUNCTION nod_ops_private.held_quantity(p_event_id uuid, p_ticket_type_id uuid, p_at timestamptz) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT COALESCE(SUM(oi.quantity),0) FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
  WHERE o.inventory_event_id = p_event_id AND (p_ticket_type_id IS NULL OR oi.ticket_type_id = p_ticket_type_id)
    AND (o.inventory_state IN ('committed','payment_review') OR (o.inventory_state = 'reserved' AND o.expires_at > p_at));
$fn$;

CREATE FUNCTION public.nod_waitlist_join(p_event_id uuid, p_ticket_type_id uuid, p_email text, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_email text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email,'')));
  v_name text := pg_catalog.btrim(COALESCE(p_name,'')); v_sold boolean; v_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT x.* INTO e FROM public.events x WHERE x.id = p_event_id AND x.status::text IN ('published','sold_out') AND x.starts_at > v_at;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR pg_catalog.char_length(v_email) > 254
     OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 OR v_name ~ '[[:cntrl:]]'
     OR (p_ticket_type_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ticket_types tt WHERE tt.id = p_ticket_type_id AND tt.event_id = p_event_id)) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  -- Only offered when actually sold out (event status, event capacity, or the chosen ticket type).
  v_sold := e.status::text = 'sold_out'
    OR (e.capacity IS NOT NULL AND nod_ops_private.held_quantity(e.id, NULL, v_at) >= e.capacity)
    OR (p_ticket_type_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.ticket_types tt WHERE tt.id = p_ticket_type_id
        AND tt.quantity_available IS NOT NULL AND nod_ops_private.held_quantity(e.id, tt.id, v_at) >= tt.quantity_available));
  IF NOT v_sold THEN RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'tickets_available'); END IF;
  INSERT INTO nod_ops_private.waitlist(event_id, ticket_type_id, email, name) VALUES (p_event_id, p_ticket_type_id, v_email, v_name)
  ON CONFLICT DO NOTHING;
  -- Identical response whether newly added or already present: no enumeration of who is waiting.
  RETURN pg_catalog.jsonb_build_object('success', true, 'result', 'registered');
END $fn$;

CREATE FUNCTION public.nod_ops_waitlist(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'waitlist.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  RETURN pg_catalog.jsonb_build_object('success', true, 'entries', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', w.id, 'name', w.name, 'email', w.email, 'ticketType', tt.name, 'status', w.status, 'note', w.note, 'createdAt', w.created_at)
    ORDER BY w.created_at), '[]'::jsonb) FROM nod_ops_private.waitlist w LEFT JOIN public.ticket_types tt ON tt.id = w.ticket_type_id
    WHERE w.event_id = p_event_id));
END $fn$;

CREATE FUNCTION public.nod_ops_waitlist_update(p_actor_id uuid, p_entry_id uuid, p_status text, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_event uuid; v_note text := NULLIF(pg_catalog.btrim(COALESCE(p_note,'')),'');
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'waitlist.manage');
  IF p_status IS NULL OR p_status NOT IN ('waiting','contacted','converted','withdrawn') OR pg_catalog.char_length(v_note) > 500 THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  BEGIN
    UPDATE nod_ops_private.waitlist w SET status = p_status, note = v_note, updated_at = pg_catalog.clock_timestamp()
      WHERE w.id = p_entry_id RETURNING event_id INTO v_event;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict';
  END;
  IF v_event IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'waitlist.status', v_event, 'waitlist', p_entry_id::text, pg_catalog.jsonb_build_object('status', p_status));
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- ---------------------------------------------------------------- audit read + capability probe
CREATE FUNCTION public.nod_ops_audit(p_actor_id uuid, p_event_id uuid, p_page integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'audit.read');
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(x.r ORDER BY x.recorded_at DESC, x.id DESC), '[]'::jsonb) INTO v FROM (
    SELECT a.recorded_at, a.id, pg_catalog.jsonb_build_object('at', a.recorded_at, 'action', a.action, 'entity', a.entity, 'entityId', a.entity_id,
      'actor', COALESCE((SELECT p.full_name FROM public.profiles p WHERE p.id = a.actor_id),
        CASE WHEN a.actor_id IS NULL THEN 'Unattributed (event editor)' ELSE 'Staff member' END),
      'details', a.details) AS r
    FROM nod_ops_private.audit_log a WHERE p_event_id IS NULL OR a.event_id = p_event_id
    ORDER BY a.recorded_at DESC, a.id DESC LIMIT 51 OFFSET (p_page - 1) * 50) x;
  RETURN pg_catalog.jsonb_build_object('success', true, 'page', p_page, 'hasMore', pg_catalog.jsonb_array_length(v) > 50,
    'entries', CASE WHEN pg_catalog.jsonb_array_length(v) > 50 THEN v - 50 ELSE v END);
END $fn$;

CREATE FUNCTION public.nod_ops_capabilities(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_caps jsonb;
BEGIN
  SELECT pg_catalog.jsonb_agg(DISTINCT c) INTO v_caps
  FROM pg_catalog.unnest(ARRAY['events.read','events.manage','inventory.read','orders.read','participants.read','dietary.read','checkin',
      'checkin.correct','teams.manage','schedule.manage','waitlist.read','waitlist.manage','audit.read']) AS c
  WHERE EXISTS (SELECT 1 FROM public.profile_roles pr JOIN public.profiles p ON p.id = pr.profile_id AND p.active
    WHERE pr.profile_id = p_actor_id AND nod_ops_private.role_allows(pr.role::text, c));
  IF v_caps IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Forbidden'; END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'contract', 'nod-event-ops-v1', 'capabilities', v_caps);
END $fn$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_ops_private FROM PUBLIC, anon, authenticated, service_role;
DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND (p.proname LIKE 'nod\_ops\_%' OR p.proname IN ('nod_participant_tickets','nod_participant_update','nod_waitlist_join')) LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $grants$;
COMMIT;
