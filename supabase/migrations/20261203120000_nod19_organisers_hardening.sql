-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- NOD-19: privilege hardening, simplified organiser model, public event states, team planner,
-- event duplication, finance, guest ticket links, notification outbox, dietary retention.
-- Requires 20261203090000_event_operations and 20261203100000_public_event_availability (proven by effects).
BEGIN;
SET LOCAL search_path = '';
DO $pre$
BEGIN
  IF current_user <> 'postgres' OR pg_catalog.current_setting('server_version_num')::integer < 170000 THEN
    RAISE EXCEPTION 'Trusted postgres / PostgreSQL 17 required';
  END IF;
  IF pg_catalog.to_regnamespace('nod_ops_private') IS NULL
     OR pg_catalog.to_regprocedure('public.nod_public_availability(uuid)') IS NULL
     OR pg_catalog.to_regclass('nod_ops_private.event_expenses') IS NOT NULL THEN
    RAISE EXCEPTION 'Event operations required first; NOD-19 must not be applied twice';
  END IF;
END $pre$;

-- =====================================================================================
-- 1. Privilege hardening (hosted audit: browser roles held full DML on most public tables,
--    and default privileges auto-granted every new object). RLS stays enabled everywhere.
-- =====================================================================================
DO $harden$
DECLARE r record; v_role text;
BEGIN
  FOR r IN SELECT c.oid, c.relname, c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p') LOOP
    EXECUTE pg_catalog.format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE public.%I FROM PUBLIC, anon, authenticated', r.relname);
    -- Browser reads only where a policy actually grants that role something.
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF r.relkind <> 'v' AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = r.oid AND p.polcmd IN ('r','*')
           AND (p.polroles = '{0}' OR (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = v_role) = ANY (p.polroles))) THEN
        EXECUTE pg_catalog.format('REVOKE SELECT ON TABLE public.%I FROM %I', r.relname, v_role);
      END IF;
    END LOOP;
  END LOOP;
END $harden$;
-- The only browser write: own profile name/phone (A04 column grant; RLS restricts to own row).
GRANT UPDATE (full_name, phone) ON TABLE public.profiles TO authenticated;
-- The account history view is security_invoker and reads only RLS-protected own rows.
REVOKE SELECT ON TABLE public.player_event_history FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
DO $fns$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname NOT IN ('nod_public_availability','guard_profile_person_ownership') LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END $fns$;
-- Future objects created by postgres in public are private unless explicitly granted.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
-- PostgreSQL's built-in PUBLIC EXECUTE on new functions can only be removed by a global default.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- =====================================================================================
-- 2. Simplified organiser model. NOD is four friends: every assigned role (owner, admin,
--    editor, finance) is a trusted organiser with the same application rights. Technical
--    ownership lives outside the app (Supabase/Vercel/GitHub access). Roles are still only
--    assignable server-side (profile_roles has no browser write privilege or policy).
-- =====================================================================================
CREATE OR REPLACE FUNCTION nod_admin_private.authorize(p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Unsupported administration transaction';
  END IF;
  PERFORM p.id FROM public.profiles AS p WHERE p.id = p_actor_id AND p.active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Administration forbidden'; END IF;
  PERFORM pr.profile_id FROM public.profile_roles AS pr WHERE pr.profile_id = p_actor_id ORDER BY pr.role FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD80', MESSAGE='Administration forbidden'; END IF;
END $fn$;
CREATE OR REPLACE FUNCTION nod_ops_private.role_allows(p_role text, p_capability text) RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT p_role IN ('owner','admin','editor','finance') AND p_capability IS NOT NULL;
$fn$;
REVOKE ALL ON FUNCTION nod_admin_private.authorize(uuid), nod_ops_private.role_allows(text,text) FROM PUBLIC, anon, authenticated, service_role;

-- =====================================================================================
-- 3. Public event states: published, sold out, cancelled and completed events are publicly
--    visible (clearly labelled by the website); drafts stay private. Checkout still accepts
--    only 'published' (A09), so other states can never sell tickets. Organisers can archive
--    a completed or cancelled event (archived_at), which hides it from the public site
--    without changing its status or any of its records; archiving is reversible.
-- =====================================================================================
ALTER TABLE public.events ADD COLUMN archived_at timestamptz;
-- Only finished or cancelled events stay archived: reopening an event (any other status) un-archives it.
CREATE FUNCTION nod_ops_private.events_archive_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF NEW.archived_at IS NOT NULL AND NEW.status::text NOT IN ('completed','cancelled') THEN NEW.archived_at := NULL; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER events_archive_guard BEFORE INSERT OR UPDATE OF status, archived_at ON public.events
  FOR EACH ROW EXECUTE FUNCTION nod_ops_private.events_archive_guard();
DROP POLICY "Public can view published events" ON public.events;
CREATE POLICY "Public can view public events" ON public.events FOR SELECT TO anon, authenticated
  USING (status IN ('published','sold_out','completed','cancelled') AND archived_at IS NULL);

CREATE FUNCTION public.nod_ops_archive_event(p_actor_id uuid, p_event_id uuid, p_archived boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.manage');
  SELECT x.* INTO e FROM public.events x WHERE x.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF p_archived IS NULL OR (p_archived AND e.status::text NOT IN ('completed','cancelled')) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF p_archived IS DISTINCT FROM (e.archived_at IS NOT NULL) THEN
    UPDATE public.events x SET archived_at = CASE WHEN p_archived THEN pg_catalog.clock_timestamp() END WHERE x.id = p_event_id;
    PERFORM nod_ops_private.audit(p_actor_id, CASE WHEN p_archived THEN 'event.archived' ELSE 'event.unarchived' END, p_event_id, 'event', p_event_id::text, '{}'::jsonb);
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'archived', p_archived);
END $fn$;

-- =====================================================================================
-- 4. Team planner: proposals (unlocked) can be regenerated; confirmation locks them.
-- =====================================================================================
CREATE FUNCTION public.nod_ops_setup_teams(p_actor_id uuid, p_event_id uuid, p_count integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE c record; v_have integer; v_made integer := 0;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  IF p_count IS NULL OR p_count NOT BETWEEN 2 AND 12 THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  SELECT COUNT(*) INTO v_have FROM public.event_teams et WHERE et.event_id = p_event_id;
  FOR c IN SELECT tc.id, tc.name FROM public.team_colours tc WHERE tc.active
      AND NOT EXISTS (SELECT 1 FROM public.event_teams et WHERE et.event_id = p_event_id AND et.team_colour_id = tc.id)
      ORDER BY tc.sort_order, tc.name LIMIT GREATEST(p_count - v_have, 0) LOOP
    INSERT INTO public.event_teams(event_id, name, team_colour_id) VALUES (p_event_id, 'Team ' || c.name, c.id) ON CONFLICT DO NOTHING;
    v_made := v_made + 1;
  END LOOP;
  PERFORM nod_ops_private.audit(p_actor_id, 'teams.setup', p_event_id, 'event', p_event_id::text, pg_catalog.jsonb_build_object('created', v_made));
  RETURN pg_catalog.jsonb_build_object('success', true, 'created', v_made);
END $fn$;

-- Regenerate: drop unconfirmed proposals, then propose a balanced fill around the locked assignments.
CREATE FUNCTION public.nod_ops_regenerate_teams(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_removed integer; v jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  DELETE FROM public.team_assignments ta WHERE ta.event_id = p_event_id AND NOT ta.locked;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  SELECT (public.nod_ops_distribute_teams(p_actor_id, p_event_id, false, NULL)) INTO v;
  v := public.nod_ops_distribute_teams(p_actor_id, p_event_id, true, (v->>'unassigned')::integer);
  RETURN v || pg_catalog.jsonb_build_object('replacedProposals', v_removed);
END $fn$;

CREATE FUNCTION public.nod_ops_confirm_teams(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v integer;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'teams.manage');
  PERFORM nod_admin_private.lock_event(p_event_id);
  UPDATE public.team_assignments ta SET locked = true WHERE ta.event_id = p_event_id AND NOT ta.locked;
  GET DIAGNOSTICS v = ROW_COUNT;
  PERFORM nod_ops_private.audit(p_actor_id, 'teams.confirmed', p_event_id, 'event', p_event_id::text, pg_catalog.jsonb_build_object('confirmed', v));
  RETURN pg_catalog.jsonb_build_object('success', true, 'confirmed', v);
END $fn$;

-- =====================================================================================
-- 5. Duplicate an event (structure only, never transactional data). Starts as a draft with
--    the new dates; ticket sale windows are cleared so they must be reviewed; programme
--    entries shift with the event and are unpublished.
-- =====================================================================================
CREATE FUNCTION public.nod_ops_duplicate_event(p_actor_id uuid, p_source_id uuid, p_name text, p_slug text, p_starts_at timestamptz, p_ends_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE s public.events%ROWTYPE; v_id uuid; v_shift interval; v_name text := pg_catalog.btrim(COALESCE(p_name,'')); t record; v_new uuid; m jsonb := '{}'::jsonb;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.manage');
  SELECT x.* INTO s FROM public.events x WHERE x.id = p_source_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 OR p_slug IS NULL OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR pg_catalog.char_length(p_slug) > 160
     OR p_starts_at IS NULL OR NOT pg_catalog.isfinite(p_starts_at) OR p_starts_at <= pg_catalog.now()
     OR (p_ends_at IS NOT NULL AND p_ends_at <= p_starts_at) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  IF EXISTS (SELECT 1 FROM public.events e WHERE e.slug = p_slug) THEN RAISE EXCEPTION USING ERRCODE='NOD82', MESSAGE='Conflict'; END IF;
  v_shift := p_starts_at - s.starts_at;
  INSERT INTO public.events(name, slug, short_description, description, location_name, location_address, starts_at, ends_at, capacity, status,
      catering_included, featured_image_url, created_by, location_id, event_type)
  VALUES (v_name, p_slug, s.short_description, s.description, s.location_name, s.location_address, p_starts_at,
      COALESCE(p_ends_at, s.ends_at + v_shift), s.capacity, 'draft', s.catering_included, s.featured_image_url, p_actor_id, s.location_id, s.event_type)
  RETURNING id INTO v_id;
  INSERT INTO public.ticket_types(event_id, name, description, price_cents, quantity_available, sales_start, sales_end, catering_included, active)
    SELECT v_id, tt.name, tt.description, tt.price_cents, tt.quantity_available, NULL, NULL, tt.catering_included, tt.active
    FROM public.ticket_types tt WHERE tt.event_id = s.id;
  INSERT INTO nod_ops_private.event_settings(event_id, require_claim, require_phone, require_dietary_confirmation)
    SELECT v_id, x.require_claim, x.require_phone, x.require_dietary_confirmation FROM nod_ops_private.event_settings x WHERE x.event_id = s.id;
  FOR t IN SELECT et.id, et.name, et.team_colour_id FROM public.event_teams et WHERE et.event_id = s.id LOOP
    INSERT INTO public.event_teams(event_id, name, team_colour_id) VALUES (v_id, t.name, t.team_colour_id) RETURNING id INTO v_new;
    m := m || pg_catalog.jsonb_build_object(t.id::text, v_new);
  END LOOP;
  INSERT INTO public.event_games(event_id, game_id, sort_order) SELECT v_id, eg.game_id, eg.sort_order FROM public.event_games eg WHERE eg.event_id = s.id;
  FOR t IN SELECT sc.* FROM public.event_schedule sc WHERE sc.event_id = s.id LOOP
    INSERT INTO public.event_schedule(event_id, game_id, title, description, starts_at, ends_at, sort_order, location, published)
      VALUES (v_id, t.game_id, t.title, t.description, t.starts_at + v_shift, t.ends_at + v_shift, t.sort_order, t.location, false) RETURNING id INTO v_new;
    INSERT INTO public.event_schedule_teams(schedule_id, team_id)
      SELECT v_new, (m->>st.team_id::text)::uuid FROM public.event_schedule_teams st WHERE st.schedule_id = t.id AND m ? st.team_id::text;
    INSERT INTO nod_ops_private.schedule_notes(schedule_id, notes) SELECT v_new, n.notes FROM nod_ops_private.schedule_notes n WHERE n.schedule_id = t.id;
  END LOOP;
  PERFORM nod_ops_private.audit(p_actor_id, 'event.duplicated', v_id, 'event', v_id::text, pg_catalog.jsonb_build_object('source', s.id));
  RETURN pg_catalog.jsonb_build_object('success', true, 'eventId', v_id, 'shiftedBy', v_shift::text);
END $fn$;

-- =====================================================================================
-- 6. Finance: practical event summary + simple expenses (integer cents only).
-- =====================================================================================
CREATE TABLE nod_ops_private.event_expenses (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE RESTRICT,
  description text NOT NULL CHECK (pg_catalog.char_length(description) BETWEEN 1 AND 200),
  spent_on date NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 0 AND 100000000),
  category text NOT NULL CHECK (category IN ('venue','materials','food','prizes','other')),
  estimate boolean NOT NULL DEFAULT false,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX event_expenses_event_idx ON nod_ops_private.event_expenses(event_id);
ALTER TABLE nod_ops_private.event_expenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON nod_ops_private.event_expenses FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.nod_ops_finance(p_actor_id uuid, p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_at timestamptz := pg_catalog.clock_timestamp(); r jsonb; x jsonb; v_exp bigint; v_exp_est bigint; v_venue bigint;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  e := nod_ops_private.require_event(p_event_id);
  SELECT pg_catalog.jsonb_build_object(
    'ticketsSold', COALESCE(SUM(q.qty) FILTER (WHERE o.inventory_state = 'committed' AND o.status::text = 'paid'), 0),
    'grossConfirmedCents', COALESCE(SUM(o.total_cents) FILTER (WHERE o.inventory_state = 'committed' AND o.status::text IN ('paid','refunded')), 0),
    'outstandingCents', COALESCE(SUM(o.total_cents) FILTER (WHERE o.inventory_state = 'reserved' AND o.expires_at > v_at AND o.status::text = 'pending'), 0),
    'reviewCents', COALESCE(SUM(o.total_cents) FILTER (WHERE o.inventory_state = 'payment_review'), 0),
    'refundedCents', COALESCE(SUM(o.total_cents) FILTER (WHERE o.status::text = 'refunded'), 0))
  INTO r FROM public.orders o LEFT JOIN LATERAL (SELECT SUM(oi.quantity) qty FROM public.order_items oi WHERE oi.order_id = o.id) q ON true
  WHERE o.inventory_event_id = p_event_id;
  r := r || pg_catalog.jsonb_build_object('providerFeesCents', (SELECT COALESCE(SUM(p.provider_fee_cents),0) FROM public.payments p
    JOIN public.orders o ON o.id = p.order_id WHERE o.inventory_event_id = p_event_id AND p.status::text IN ('paid','refunded','partially_refunded')));
  r := r || pg_catalog.jsonb_build_object('netReceivedCents', (r->>'grossConfirmedCents')::bigint - (r->>'refundedCents')::bigint - (r->>'providerFeesCents')::bigint);
  SELECT COALESCE(SUM(amount_cents) FILTER (WHERE NOT estimate),0), COALESCE(SUM(amount_cents) FILTER (WHERE estimate),0),
         COALESCE(SUM(amount_cents) FILTER (WHERE category = 'venue'),0),
         COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', id, 'description', description, 'date', spent_on, 'amountCents', amount_cents,
           'category', category, 'estimate', estimate) ORDER BY spent_on, created_at) FILTER (WHERE id IS NOT NULL), '[]'::jsonb)
    INTO v_exp, v_exp_est, v_venue, x FROM nod_ops_private.event_expenses WHERE event_id = p_event_id;
  r := r || pg_catalog.jsonb_build_object('expensesCents', v_exp, 'estimatedExpensesCents', v_exp_est, 'venueCostsCents', v_venue,
    'resultCents', (r->>'netReceivedCents')::bigint - v_exp - v_exp_est,
    'isEstimate', v_exp_est > 0 OR (r->>'outstandingCents')::bigint > 0 OR (r->>'reviewCents')::bigint > 0);
  RETURN pg_catalog.jsonb_build_object('success', true, 'eventName', e.name, 'summary', r, 'expenses', x,
    'orders', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('orderNumber', o.order_number, 'date', COALESCE(o.paid_at, o.created_at),
      'status', o.status, 'state', o.inventory_state, 'totalCents', o.total_cents,
      'feeCents', (SELECT COALESCE(SUM(p.provider_fee_cents),0) FROM public.payments p WHERE p.order_id = o.id AND p.status::text IN ('paid','refunded','partially_refunded')))
      ORDER BY o.created_at), '[]'::jsonb) FROM public.orders o WHERE o.inventory_event_id = p_event_id AND o.status::text IN ('paid','refunded')));
END $fn$;

CREATE FUNCTION public.nod_ops_save_expense(p_actor_id uuid, p_event_id uuid, p_expense_id uuid, p_expense jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_desc text; v_id uuid;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  IF pg_catalog.jsonb_typeof(p_expense) IS DISTINCT FROM 'object' OR (p_expense - ARRAY['description','date','amountCents','category','estimate']) <> '{}'::jsonb
     OR (p_expense->>'date') !~ '^\d{4}-\d{2}-\d{2}$' OR (p_expense->>'amountCents') !~ '^[0-9]{1,9}$' OR pg_catalog.jsonb_typeof(p_expense->'amountCents') <> 'number'
     OR (p_expense->>'category') NOT IN ('venue','materials','food','prizes','other') OR pg_catalog.jsonb_typeof(p_expense->'estimate') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  v_desc := nod_ops_private.text_field(p_expense, 'description', 200, true);
  BEGIN PERFORM (p_expense->>'date')::date; EXCEPTION WHEN others THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END;
  IF p_expense_id IS NULL THEN
    INSERT INTO nod_ops_private.event_expenses(event_id, description, spent_on, amount_cents, category, estimate, created_by)
    VALUES (p_event_id, v_desc, (p_expense->>'date')::date, (p_expense->>'amountCents')::integer, p_expense->>'category', (p_expense->>'estimate')::boolean, p_actor_id)
    RETURNING id INTO v_id;
  ELSE
    UPDATE nod_ops_private.event_expenses x SET description = v_desc, spent_on = (p_expense->>'date')::date, amount_cents = (p_expense->>'amountCents')::integer,
      category = p_expense->>'category', estimate = (p_expense->>'estimate')::boolean WHERE x.id = p_expense_id AND x.event_id = p_event_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'expense.saved', p_event_id, 'expense', v_id::text, pg_catalog.jsonb_build_object('amountCents', (p_expense->>'amountCents')::integer));
  RETURN pg_catalog.jsonb_build_object('success', true, 'expenseId', v_id);
END $fn$;

CREATE FUNCTION public.nod_ops_delete_expense(p_actor_id uuid, p_event_id uuid, p_expense_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  DELETE FROM nod_ops_private.event_expenses x WHERE x.id = p_expense_id AND x.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  PERFORM nod_ops_private.audit(p_actor_id, 'expense.deleted', p_event_id, 'expense', p_expense_id::text, '{}'::jsonb);
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- =====================================================================================
-- 7. Guest ticket links: per-ticket, random, hashed, expiring and revocable. The server
--    sends only SHA-256(token); the raw token is returned once to an organiser (or mailed).
-- =====================================================================================
CREATE TABLE nod_ops_private.ticket_links (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  ticket_id uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by uuid
);
CREATE INDEX ticket_links_ticket_idx ON nod_ops_private.ticket_links(ticket_id);
ALTER TABLE nod_ops_private.ticket_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON nod_ops_private.ticket_links FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION nod_ops_private.issue_ticket_link(p_ticket_id uuid, p_created_by uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_token text; v_exp timestamptz;
BEGIN
  SELECT COALESCE(e.ends_at, e.starts_at) + interval '7 days' INTO v_exp FROM public.tickets t JOIN public.events e ON e.id = t.event_id
    WHERE t.id = p_ticket_id AND t.status::text IN ('valid','checked_in');
  IF v_exp IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  UPDATE nod_ops_private.ticket_links l SET revoked_at = pg_catalog.clock_timestamp() WHERE l.ticket_id = p_ticket_id AND l.revoked_at IS NULL;
  v_token := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO nod_ops_private.ticket_links(token_hash, ticket_id, expires_at, created_by)
    VALUES (pg_catalog.encode(extensions.digest(v_token, 'sha256'), 'hex'), p_ticket_id, v_exp, p_created_by);
  RETURN v_token;
END $fn$;

CREATE FUNCTION public.nod_ops_ticket_link(p_actor_id uuid, p_ticket_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_token text; v_event uuid;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'participants.read');
  v_token := nod_ops_private.issue_ticket_link(p_ticket_id, p_actor_id);
  SELECT t.event_id INTO v_event FROM public.tickets t WHERE t.id = p_ticket_id;
  PERFORM nod_ops_private.audit(p_actor_id, 'ticket.link_issued', v_event, 'ticket', p_ticket_id::text, '{}'::jsonb);
  RETURN pg_catalog.jsonb_build_object('success', true, 'token', v_token);
END $fn$;

-- Service-only: issue a fresh personal link while delivering a reminder (cron, delivery enabled only).
CREATE FUNCTION public.nod_issue_ticket_link_for_delivery(p_ticket_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  RETURN pg_catalog.jsonb_build_object('success', true, 'token', nod_ops_private.issue_ticket_link(p_ticket_id, NULL));
END $fn$;

CREATE FUNCTION nod_ops_private.linked_ticket(p_token_hash text, p_lock boolean) RETURNS public.tickets
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  SELECT x.* INTO t FROM public.tickets x JOIN nod_ops_private.ticket_links l ON l.ticket_id = x.id
    WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.expires_at > pg_catalog.clock_timestamp() AND x.status::text IN ('valid','checked_in');
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  IF p_lock THEN PERFORM 1 FROM public.tickets x WHERE x.id = t.id FOR UPDATE; END IF;
  RETURN t;
END $fn$;

CREATE FUNCTION public.nod_guest_ticket(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE; e public.events%ROWTYPE; s nod_ops_private.event_settings%ROWTYPE;
BEGIN
  t := nod_ops_private.linked_ticket(p_token_hash, false);
  SELECT x.* INTO e FROM public.events x WHERE x.id = t.event_id;
  SELECT x.* INTO s FROM nod_ops_private.event_settings x WHERE x.event_id = e.id;
  RETURN pg_catalog.jsonb_build_object('success', true, 'ticket', pg_catalog.jsonb_build_object(
    'ticketNumber', t.ticket_number, 'status', t.status, 'qrToken', CASE WHEN t.status::text = 'valid' THEN t.qr_token END, 'checkedInAt', t.checked_in_at,
    'ticketType', (SELECT tt.name FROM public.ticket_types tt WHERE tt.id = t.ticket_type_id),
    'event', pg_catalog.jsonb_build_object('name', e.name, 'slug', e.slug, 'startsAt', e.starts_at, 'endsAt', e.ends_at, 'status', e.status,
      'location', COALESCE((SELECT l.name FROM public.locations l WHERE l.id = e.location_id), e.location_name)),
    'participant', pg_catalog.jsonb_build_object('firstName', t.holder_first_name, 'lastName', t.holder_last_name, 'phone', t.holder_phone,
      'dietaryRequirements', t.dietary_requirements,
      'dietaryConfirmed', EXISTS (SELECT 1 FROM nod_ops_private.ticket_registration r WHERE r.ticket_id = t.id AND r.dietary_confirmed_at IS NOT NULL)),
    'registrationComplete', nod_ops_private.registration_complete(t, s),
    'requirements', pg_catalog.jsonb_build_object('phone', COALESCE(s.require_phone,false), 'dietaryConfirmation', COALESCE(s.require_dietary_confirmation,false)),
    'editable', t.status::text = 'valid' AND e.status::text IN ('published','sold_out') AND e.starts_at > pg_catalog.now(),
    'team', (SELECT pg_catalog.jsonb_build_object('name', et.name, 'colour', tc.hex_colour, 'colourName', tc.name) FROM public.team_assignments ta
      JOIN public.event_teams et ON et.id = ta.team_id LEFT JOIN public.team_colours tc ON tc.id = et.team_colour_id WHERE ta.ticket_id = t.id AND ta.locked)));
END $fn$;

CREATE FUNCTION public.nod_guest_ticket_update(p_token_hash text, p_fields jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE t public.tickets%ROWTYPE; e public.events%ROWTYPE; v_first text; v_last text; v_phone text; v_diet text; v_confirm boolean;
BEGIN
  t := nod_ops_private.linked_ticket(p_token_hash, true);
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
  UPDATE public.tickets x SET holder_first_name = v_first, holder_last_name = v_last, holder_phone = v_phone, dietary_requirements = COALESCE(v_diet, '') WHERE x.id = t.id;
  INSERT INTO nod_ops_private.ticket_registration(ticket_id, dietary_confirmed_at, updated_at)
  VALUES (t.id, CASE WHEN v_confirm THEN pg_catalog.clock_timestamp() END, pg_catalog.clock_timestamp())
  ON CONFLICT (ticket_id) DO UPDATE SET dietary_confirmed_at = CASE WHEN v_confirm
      THEN COALESCE(nod_ops_private.ticket_registration.dietary_confirmed_at, EXCLUDED.dietary_confirmed_at) END, updated_at = EXCLUDED.updated_at;
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- =====================================================================================
-- 8. Notification outbox (deduplicated) + registration reminders. Delivery is done by the
--    app's cron route only when email delivery is explicitly enabled. While delivery is
--    disabled, messages are HELD as 'pending' (never discarded for that reason). Every
--    message carries an expiry, and a sweep (run on every cron pass and again immediately
--    before each claim) marks stale messages 'expired' and no-longer-accurate messages
--    'cancelled', so enabling email later never sends outdated notifications.
--    SMTP cannot guarantee exactly-once delivery: when the outcome of a send is unknown
--    (connection lost after the message was handed over, or a worker stopped mid-send and
--    its lease expired) the message becomes 'uncertain' and is NEVER retried automatically,
--    so recipients do not receive duplicates; organisers see the count. Failures that are
--    known to have happened before hand-over are retried (max 5 attempts); permanent
--    rejections become 'rejected'.
--    Payloads hold no dietary data; subjects never contain personal details.
-- =====================================================================================
ALTER TABLE nod_ops_private.event_settings
  ADD COLUMN reminder_days integer[] NOT NULL DEFAULT ARRAY[14,3] CHECK (pg_catalog.cardinality(reminder_days) <= 5),
  ADD COLUMN retain_dietary_until timestamptz,
  ADD COLUMN retain_dietary_reason text CHECK (pg_catalog.char_length(retain_dietary_reason) <= 300);
CREATE TABLE nod_ops_private.email_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dedupe_key text NOT NULL UNIQUE CHECK (pg_catalog.char_length(dedupe_key) <= 200),
  kind text NOT NULL CHECK (kind IN ('registration_reminder','event_cancelled','event_update','waitlist_update','ticket_access','purchase_confirmation')),
  recipient_email text NOT NULL CHECK (pg_catalog.char_length(recipient_email) BETWEEN 3 AND 254),
  event_id uuid REFERENCES public.events(id) ON DELETE CASCADE,
  ticket_id uuid REFERENCES public.tickets(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.octet_length(payload::text) <= 4000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','failed','suppressed','cancelled','expired','uncertain','rejected')),
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0, last_error text CHECK (pg_catalog.char_length(last_error) <= 300),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(), sent_at timestamptz, locked_until timestamptz
);
CREATE INDEX email_outbox_pending_idx ON nod_ops_private.email_outbox(status, created_at);
ALTER TABLE nod_ops_private.email_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON nod_ops_private.email_outbox FROM PUBLIC, anon, authenticated, service_role;

-- Expire and cancel pending messages that would no longer be correct to send. Rules:
--   expired:   past expires_at, or the event has started (reminders, cancellation notices)
--              or ended (programme updates) by its CURRENT dates.
--   cancelled: reminder whose registration is complete, ticket no longer valid or event no
--              longer active, or superseded by a newer pending reminder for the same ticket;
--              cancellation notice for an event that is no longer cancelled; programme update
--              for an event that is no longer published/sold out, or for a recipient who no
--              longer holds a paid order; any ticket-bound message whose ticket is not valid.
CREATE FUNCTION nod_ops_private.sweep_outbox(p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_exp integer; v_can integer; v_pending integer;
BEGIN
  -- Serialise outbox maintenance (sweeps and claims) so concurrent runs cannot deadlock.
  PERFORM pg_catalog.pg_advisory_xact_lock(7240019001);
  UPDATE nod_ops_private.email_outbox x SET status = 'expired', locked_until = NULL, last_error = 'expired before delivery'
  WHERE x.status = 'pending' AND (x.expires_at <= p_now OR EXISTS (SELECT 1 FROM public.events e WHERE e.id = x.event_id AND
    CASE WHEN x.kind IN ('registration_reminder','event_cancelled') THEN e.starts_at <= p_now
         ELSE COALESCE(e.ends_at, e.starts_at + interval '1 day') <= p_now END));
  GET DIAGNOSTICS v_exp = ROW_COUNT;
  UPDATE nod_ops_private.email_outbox x SET status = 'cancelled', locked_until = NULL, last_error = 'no longer applicable'
  WHERE x.status = 'pending' AND (
       (x.kind = 'registration_reminder' AND (
          EXISTS (SELECT 1 FROM nod_ops_private.email_outbox y WHERE y.ticket_id = x.ticket_id AND y.kind = 'registration_reminder'
                  AND y.status = 'pending' AND y.id > x.id)
          OR NOT EXISTS (SELECT 1 FROM public.tickets t JOIN public.events e ON e.id = t.event_id LEFT JOIN nod_ops_private.event_settings s ON s.event_id = e.id
                  WHERE t.id = x.ticket_id AND e.status::text IN ('published','sold_out') AND t.status::text = 'valid'
                  AND NOT nod_ops_private.registration_complete(t, s))))
    OR (x.kind = 'event_cancelled' AND NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = x.event_id AND e.status::text = 'cancelled'))
    OR (x.kind = 'event_update' AND (
          NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = x.event_id AND e.status::text IN ('published','sold_out'))
          OR NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.inventory_event_id = x.event_id AND o.status::text = 'paid'
                  AND pg_catalog.lower(o.customer_email) = x.recipient_email)))
    OR (x.ticket_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = x.ticket_id AND t.status::text IN ('valid','checked_in'))));
  GET DIAGNOSTICS v_can = ROW_COUNT;
  SELECT COUNT(*) INTO v_pending FROM nod_ops_private.email_outbox x WHERE x.status = 'pending';
  RETURN pg_catalog.jsonb_build_object('success', true, 'expired', v_exp, 'cancelled', v_can, 'pending', v_pending);
END $fn$;

-- Cron entry point while delivery is disabled (and before claiming): tidy the queue, report what is held.
CREATE FUNCTION public.nod_sweep_outbox(p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_now IS NULL OR NOT pg_catalog.isfinite(p_now) THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  RETURN nod_ops_private.sweep_outbox(p_now);
END $fn$;

-- Queue reminders for incomplete registrations of upcoming, active events at each configured offset.
CREATE FUNCTION public.nod_queue_registration_reminders(p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v integer;
BEGIN
  IF p_now IS NULL OR NOT pg_catalog.isfinite(p_now) THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  WITH due AS (
    SELECT t.id ticket_id, e.id event_id, e.name event_name, e.slug, e.starts_at, d.day,
      COALESCE(NULLIF(pg_catalog.btrim(t.holder_email),''), o.customer_email) email
    FROM public.tickets t JOIN public.events e ON e.id = t.event_id JOIN public.orders o ON o.id = t.order_id
    LEFT JOIN nod_ops_private.event_settings s ON s.event_id = e.id
    CROSS JOIN LATERAL pg_catalog.unnest(COALESCE(s.reminder_days, ARRAY[14,3])) AS d(day)
    WHERE e.status::text IN ('published','sold_out') AND t.status::text = 'valid' AND e.starts_at > p_now
      AND e.starts_at - pg_catalog.make_interval(days => d.day) <= p_now
      AND NOT nod_ops_private.registration_complete(t, s))
  INSERT INTO nod_ops_private.email_outbox(dedupe_key, kind, recipient_email, event_id, ticket_id, payload, expires_at)
    SELECT 'registration_reminder:' || ticket_id || ':' || day, 'registration_reminder', pg_catalog.lower(email), event_id, ticket_id,
      pg_catalog.jsonb_build_object('eventName', event_name, 'eventSlug', slug, 'startsAt', starts_at), starts_at
    FROM due WHERE email IS NOT NULL AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v = ROW_COUNT;
  -- Reminders stop once registration is complete or the event is cancelled; only the newest is kept.
  PERFORM nod_ops_private.sweep_outbox(p_now);
  RETURN pg_catalog.jsonb_build_object('success', true, 'queued', v);
END $fn$;

-- Organisers announce a cancellation or programme update to all valid ticket purchasers (one mail per address).
CREATE FUNCTION public.nod_ops_notify_event(p_actor_id uuid, p_event_id uuid, p_kind text, p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v integer; v_msg text := pg_catalog.btrim(COALESCE(p_message,'')); v_batch text := pg_catalog.to_char(pg_catalog.clock_timestamp(), 'YYYYMMDDHH24MI');
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.manage');
  e := nod_ops_private.require_event(p_event_id);
  IF p_kind NOT IN ('event_cancelled','event_update') OR pg_catalog.char_length(v_msg) NOT BETWEEN 1 AND 2000 OR (p_kind = 'event_cancelled' AND e.status::text <> 'cancelled') THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  -- A notice about an event that has already started (cancellation) or ended (update) is never useful.
  IF (CASE WHEN p_kind = 'event_cancelled' THEN e.starts_at ELSE COALESCE(e.ends_at, e.starts_at + interval '1 day') END) <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  INSERT INTO nod_ops_private.email_outbox(dedupe_key, kind, recipient_email, event_id, payload, expires_at)
    SELECT DISTINCT ON (pg_catalog.lower(o.customer_email)) p_kind || ':' || p_event_id || ':' || v_batch || ':' || pg_catalog.lower(o.customer_email), p_kind,
      pg_catalog.lower(o.customer_email), p_event_id, pg_catalog.jsonb_build_object('eventName', e.name, 'eventSlug', e.slug, 'startsAt', e.starts_at, 'message', v_msg),
      CASE WHEN p_kind = 'event_cancelled' THEN e.starts_at ELSE COALESCE(e.ends_at, e.starts_at + interval '1 day') END
    FROM public.orders o WHERE o.inventory_event_id = p_event_id AND o.status::text = 'paid'
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v = ROW_COUNT;
  PERFORM nod_ops_private.audit(p_actor_id, 'event.notified', p_event_id, 'event', p_event_id::text, pg_catalog.jsonb_build_object('kind', p_kind, 'recipients', v));
  RETURN pg_catalog.jsonb_build_object('success', true, 'queued', v);
END $fn$;

-- Claim a batch for delivery (skip-locked, max 5 attempts; an expired lease becomes uncertain, never resent).
CREATE FUNCTION public.nod_claim_outbox(p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v jsonb;
BEGIN
  -- Re-validate everything immediately before claiming: nothing stale or superseded is ever handed out.
  -- An expired lease means a worker stopped mid-send: the outcome is unknown, so never resend it.
  PERFORM pg_catalog.pg_advisory_xact_lock(7240019001);
  UPDATE nod_ops_private.email_outbox x SET status = 'uncertain', locked_until = NULL,
      last_error = 'delivery outcome unknown: worker stopped during send'
    WHERE x.status = 'processing' AND x.locked_until < pg_catalog.clock_timestamp();
  PERFORM nod_ops_private.sweep_outbox(pg_catalog.clock_timestamp());
  WITH c AS (SELECT x.id FROM nod_ops_private.email_outbox x WHERE x.status = 'pending'
      AND x.attempts < 5 AND x.expires_at > pg_catalog.clock_timestamp() ORDER BY x.created_at LIMIT LEAST(GREATEST(COALESCE(p_limit,10),1),50) FOR UPDATE SKIP LOCKED),
  u AS (UPDATE nod_ops_private.email_outbox x SET status = 'processing', attempts = x.attempts + 1, locked_until = pg_catalog.clock_timestamp() + interval '10 minutes'
    FROM c WHERE x.id = c.id RETURNING x.id, x.kind, x.recipient_email, x.payload, x.ticket_id, x.dedupe_key)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'kind', u.kind, 'to', u.recipient_email, 'payload', u.payload,
    'ticketId', u.ticket_id, 'dedupeKey', u.dedupe_key) ORDER BY u.id), '[]'::jsonb) INTO v FROM u;
  RETURN pg_catalog.jsonb_build_object('success', true, 'messages', v);
END $fn$;

CREATE FUNCTION public.nod_finish_outbox(p_id bigint, p_status text, p_error text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  -- failed = known not handed over (retried up to 5 attempts); uncertain = outcome unknown (never retried);
  -- rejected = permanent refusal by the mail server; suppressed = no template for this message kind.
  IF p_status NOT IN ('sent','failed','suppressed','uncertain','rejected') THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  UPDATE nod_ops_private.email_outbox x SET status = CASE WHEN p_status = 'failed' AND x.attempts < 5 THEN 'pending' ELSE p_status END,
    sent_at = CASE WHEN p_status = 'sent' THEN pg_catalog.clock_timestamp() END, last_error = pg_catalog.left(p_error, 300), locked_until = NULL
    WHERE x.id = p_id AND x.status = 'processing';
  RETURN pg_catalog.jsonb_build_object('success', FOUND);
END $fn$;

-- =====================================================================================
-- 9. Dietary retention: 30 days after the event ends, dietary details are cleared (set to '',
--    the columns are NOT NULL) from
--    tickets and order holders. Attendance and financial records are kept. A justified
--    per-event exception (retain_dietary_until + reason) postpones clearing.
-- =====================================================================================
CREATE FUNCTION public.nod_purge_expired_dietary(p_now timestamptz, p_apply boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_events uuid[]; v_t integer := 0; v_h integer := 0;
BEGIN
  IF p_now IS NULL OR NOT pg_catalog.isfinite(p_now) OR p_apply IS NULL THEN RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input'; END IF;
  SELECT pg_catalog.array_agg(e.id) INTO v_events FROM public.events e LEFT JOIN nod_ops_private.event_settings s ON s.event_id = e.id
    WHERE COALESCE(e.ends_at, e.starts_at) + interval '30 days' <= p_now AND (s.retain_dietary_until IS NULL OR s.retain_dietary_until <= p_now);
  IF v_events IS NULL THEN RETURN pg_catalog.jsonb_build_object('success', true, 'applied', p_apply, 'tickets', 0, 'holders', 0); END IF;
  IF p_apply THEN
    UPDATE public.tickets t SET dietary_requirements = '' WHERE t.event_id = ANY (v_events) AND t.dietary_requirements NOT IN ('', 'No restrictions');
    GET DIAGNOSTICS v_t = ROW_COUNT;
    UPDATE public.order_holders h SET dietary_requirements = '' FROM public.orders o
      WHERE o.id = h.order_id AND o.inventory_event_id = ANY (v_events) AND h.dietary_requirements NOT IN ('', 'No restrictions');
    GET DIAGNOSTICS v_h = ROW_COUNT;
    UPDATE nod_ops_private.ticket_registration r SET dietary_confirmed_at = NULL FROM public.tickets t WHERE t.id = r.ticket_id AND t.event_id = ANY (v_events);
    IF v_t + v_h > 0 THEN
      PERFORM nod_ops_private.audit(NULL, 'dietary.retention_cleared', NULL, 'retention', NULL, pg_catalog.jsonb_build_object('tickets', v_t, 'holders', v_h));
    END IF;
  ELSE
    SELECT COUNT(*) INTO v_t FROM public.tickets t WHERE t.event_id = ANY (v_events) AND t.dietary_requirements NOT IN ('', 'No restrictions');
    SELECT COUNT(*) INTO v_h FROM public.order_holders h JOIN public.orders o ON o.id = h.order_id WHERE o.inventory_event_id = ANY (v_events) AND h.dietary_requirements NOT IN ('', 'No restrictions');
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true, 'applied', p_apply, 'tickets', v_t, 'holders', v_h);
END $fn$;

CREATE FUNCTION public.nod_ops_retain_dietary(p_actor_id uuid, p_event_id uuid, p_until timestamptz, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_reason,'')),'');
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'dietary.read');
  PERFORM nod_ops_private.require_event(p_event_id);
  IF (p_until IS NOT NULL AND (v_reason IS NULL OR pg_catalog.char_length(v_reason) > 300 OR p_until > pg_catalog.now() + interval '1 year')) THEN
    RAISE EXCEPTION USING ERRCODE='NOD81', MESSAGE='Invalid input';
  END IF;
  INSERT INTO nod_ops_private.event_settings(event_id, retain_dietary_until, retain_dietary_reason) VALUES (p_event_id, p_until, v_reason)
  ON CONFLICT (event_id) DO UPDATE SET retain_dietary_until = EXCLUDED.retain_dietary_until, retain_dietary_reason = EXCLUDED.retain_dietary_reason;
  PERFORM nod_ops_private.audit(p_actor_id, 'dietary.retention_exception', p_event_id, 'event', p_event_id::text, pg_catalog.jsonb_build_object('until', p_until));
  RETURN pg_catalog.jsonb_build_object('success', true);
END $fn$;

-- =====================================================================================
-- 10. Organiser overview: actionable items only.
-- =====================================================================================
CREATE FUNCTION public.nod_ops_overview(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE v_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'events.read');
  RETURN pg_catalog.jsonb_build_object('success', true, 'events', (SELECT COALESCE(pg_catalog.jsonb_agg(x ORDER BY (x->>'startsAt')), '[]'::jsonb) FROM (
    SELECT pg_catalog.jsonb_build_object('id', e.id, 'name', e.name, 'slug', e.slug, 'status', e.status, 'startsAt', e.starts_at, 'capacity', e.capacity,
      'sold', (SELECT COALESCE(SUM(oi.quantity),0) FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.inventory_event_id = e.id AND o.inventory_state = 'committed'),
      'held', nod_ops_private.held_quantity(e.id, NULL, v_at),
      'participants', (SELECT COUNT(*) FROM public.tickets t WHERE t.event_id = e.id AND t.status::text IN ('valid','checked_in')),
      'incompleteRegistrations', (SELECT COUNT(*) FROM public.tickets t LEFT JOIN nod_ops_private.event_settings s ON s.event_id = e.id
        WHERE t.event_id = e.id AND t.status::text = 'valid' AND NOT nod_ops_private.registration_complete(t, s)),
      'withoutTeam', (SELECT COUNT(*) FROM public.tickets t WHERE t.event_id = e.id AND t.status::text IN ('valid','checked_in')
        AND NOT EXISTS (SELECT 1 FROM public.team_assignments ta WHERE ta.ticket_id = t.id AND ta.locked)),
      'unpublishedProgramme', (SELECT COUNT(*) FROM public.event_schedule sc WHERE sc.event_id = e.id AND NOT sc.published),
      'paymentsNeedingAttention', (SELECT COUNT(*) FROM public.orders o WHERE o.inventory_event_id = e.id AND o.inventory_state = 'payment_review'),
      'ticketTypes', (SELECT COUNT(*) FROM public.ticket_types tt WHERE tt.event_id = e.id AND tt.active)) x
    FROM public.events e WHERE COALESCE(e.ends_at, e.starts_at) >= v_at - interval '1 day' AND e.status::text <> 'completed') q),
    'paymentsNeedingAttention', (SELECT COUNT(*) FROM public.orders o WHERE o.inventory_state = 'payment_review'),
    'emailsWaiting', (SELECT COUNT(*) FROM nod_ops_private.email_outbox x WHERE x.status = 'pending'),
    'emailsUncertain', (SELECT COUNT(*) FROM nod_ops_private.email_outbox x WHERE x.status = 'uncertain'));
END $fn$;

-- =====================================================================================
-- 11. Purchaser name (owner registration policy, 2026-12-03): purchaser name and email are
--     mandatory on the website; every player needs a name; player emails stay optional.
--     The column and request key are optional at database level so that older clients (the
--     previous production deployment, kept as rollback target) continue to work unchanged.
--     create_checkout_draft is otherwise identical to A09 (same signature, owner and grants).
-- =====================================================================================
ALTER TABLE public.orders ADD COLUMN customer_name text
  CHECK (customer_name IS NULL OR pg_catalog.char_length(customer_name) BETWEEN 1 AND 160);
CREATE OR REPLACE FUNCTION public.create_checkout_draft(p_scope_hash text, p_key_hash text, p_payload_hash text,
  p_request jsonb, p_reservation_seconds integer DEFAULT 900)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_uuid_pattern constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_event uuid; v_event_row public.events%ROWTYPE; v_item jsonb; v_holder jsonb;
  v_type public.ticket_types%ROWTYPE; v_key nod_checkout_private.draft_keys%ROWTYPE;
  v_order uuid; v_item_id uuid; v_quantity integer := 0; v_q integer; v_pos integer := 0;
  v_subtotal bigint := 0; v_at timestamptz; v_email text; v_phone text; v_i integer; v_name text;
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
     OR (p_request - ARRAY['eventId','customerName','customerEmail','customerPhone','items','holders']) <> '{}'::jsonb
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
  -- NOD-19: purchaser name (optional here so older clients keep working; the website requires it).
  IF p_request ? 'customerName' THEN v_name := nod_checkout_private.checked_text(p_request->'customerName',160,true); END IF;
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
    customer_email,customer_phone,expires_at,inventory_event_id,inventory_state,customer_name)
  VALUES ('pending','EUR',v_subtotal::integer,0,0,v_subtotal::integer,v_email,NULLIF(v_phone,''),
    v_at + pg_catalog.make_interval(secs => p_reservation_seconds),v_event,'reserved',v_name) RETURNING id INTO v_order;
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

-- Organisers see the purchaser name in the order detail (otherwise identical to event_operations).
CREATE OR REPLACE FUNCTION public.nod_ops_order(p_actor_id uuid, p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE o public.orders%ROWTYPE;
BEGIN
  PERFORM nod_ops_private.authorize(p_actor_id, 'orders.read');
  SELECT x.* INTO o FROM public.orders x WHERE x.id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='NOD83', MESSAGE='Not found'; END IF;
  RETURN pg_catalog.jsonb_build_object('success', true,
    'order', pg_catalog.jsonb_build_object('id', o.id, 'orderNumber', o.order_number, 'eventId', o.inventory_event_id,
      'eventName', (SELECT e.name FROM public.events e WHERE e.id = o.inventory_event_id),
      'purchaserName', o.customer_name, 'purchaserEmail', o.customer_email, 'purchaserPhone', o.customer_phone, 'createdAt', o.created_at, 'paidAt', o.paid_at,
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

-- =====================================================================================
-- 12. Ticket invitation emails (ticket_email_batches) move from Resend to SMTP. SMTP has no
--     idempotency key, so a batch stuck in 'processing' (worker stopped mid-send) must not be
--     re-sent automatically: it is parked as failed with next_attempt_at = 'infinity' and an
--     'UNCERTAIN:' reason (organisers can issue personal ticket links instead). Due pending
--     and failed batches are claimed exactly as before.
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.claim_ticket_email_batches(p_limit integer DEFAULT 10)
RETURNS SETOF public.ticket_email_batches LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  UPDATE public.ticket_email_batches AS b SET status = 'failed', processing_started_at = NULL, next_attempt_at = 'infinity',
      last_error = 'UNCERTAIN: worker stopped during send; not resent automatically', updated_at = pg_catalog.now()
    WHERE b.status = 'processing' AND b.processing_started_at < pg_catalog.now() - interval '10 minutes';
  RETURN QUERY
  WITH candidates AS (
    SELECT x.id FROM public.ticket_email_batches AS x
    WHERE x.status IN ('pending','failed') AND x.next_attempt_at <= pg_catalog.now()
    ORDER BY x.next_attempt_at, x.created_at
    LIMIT LEAST(GREATEST(p_limit, 1), 25)
    FOR UPDATE SKIP LOCKED)
  UPDATE public.ticket_email_batches AS b SET status = 'processing', processing_started_at = pg_catalog.now(),
      attempt_count = b.attempt_count + 1, updated_at = pg_catalog.now()
    FROM candidates AS c WHERE b.id = c.id
  RETURNING b.*;
END $fn$;

-- ---------------------------------------------------------------- privileges for NOD-19 functions
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nod_ops_private FROM PUBLIC, anon, authenticated, service_role;
DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('nod_ops_archive_event','nod_sweep_outbox','nod_ops_setup_teams','nod_ops_regenerate_teams','nod_ops_confirm_teams','nod_ops_duplicate_event',
      'nod_ops_finance','nod_ops_save_expense','nod_issue_ticket_link_for_delivery','nod_ops_delete_expense','nod_ops_ticket_link','nod_guest_ticket','nod_guest_ticket_update',
      'nod_queue_registration_reminders','nod_ops_notify_event','nod_claim_outbox','nod_finish_outbox','nod_purge_expired_dietary','nod_ops_retain_dietary','nod_ops_overview') LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $grants$;
COMMIT;
