-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- NOD-13/17 PUBLIC AVAILABILITY. LOCAL PROPOSAL; NOT APPLIED TO HOSTED SUPABASE.
-- Requires 20261203090000_event_operations. Exposes only sold-out booleans for PUBLISHED events
-- (no counts, no orders, no personal data) so visitors see honest availability while the event
-- stays visible after selling out.
BEGIN;
SET LOCAL search_path = '';
DO $pre$
BEGIN
  IF pg_catalog.to_regnamespace('nod_ops_private') IS NULL
     OR pg_catalog.to_regprocedure('nod_ops_private.held_quantity(uuid,uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Event operations migration must be applied first';
  END IF;
END $pre$;

CREATE FUNCTION public.nod_public_availability(p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE e public.events%ROWTYPE; v_at timestamptz := pg_catalog.clock_timestamp(); v_event_full boolean;
BEGIN
  SELECT x.* INTO e FROM public.events x WHERE x.id = p_event_id AND x.status::text = 'published';
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success', false); END IF;
  v_event_full := e.capacity IS NOT NULL AND nod_ops_private.held_quantity(e.id, NULL, v_at) >= e.capacity;
  RETURN pg_catalog.jsonb_build_object('success', true, 'soldOut', v_event_full,
    'ticketTypes', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', tt.id,
      'soldOut', v_event_full OR (tt.quantity_available IS NOT NULL AND nod_ops_private.held_quantity(e.id, tt.id, v_at) >= tt.quantity_available))), '[]'::jsonb)
      FROM public.ticket_types tt WHERE tt.event_id = e.id AND tt.active));
END $fn$;
REVOKE ALL ON FUNCTION public.nod_public_availability(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.nod_public_availability(uuid) TO anon, authenticated, service_role;
-- held_quantity is private; the definer function above owns the call.
COMMIT;
