-- NOD-19 (2026-12-03): approved by the NOD owner for hosted NODDB and applied via the Supabase migration API.
-- Applied versions and checksums: supabase/migration-ledger.json. Never edit this file after application.
-- Assignment 04: review and test on an approved isolated Supabase target first.
-- This migration must NOT be applied automatically to hosted NOD.
BEGIN;

-- Table grants override column restrictions, so remove both grant levels first.
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL (id, full_name, phone, active, created_at, updated_at, person_id)
  ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, phone) ON TABLE public.profiles TO authenticated;

-- The old UUID-only linkage API is retired. Its body is retained for review;
-- even an accidental future EXECUTE grant cannot restore browser column access.
REVOKE ALL ON FUNCTION public.link_my_profile_to_person(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- Defense in depth against inherited/future grants. AFTER checks the final row
-- after BEFORE triggers. Do not trust request claims or user-settable settings.
CREATE OR REPLACE FUNCTION public.guard_profile_person_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.person_id IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NOT (NEW.person_id IS DISTINCT FROM OLD.person_id) THEN
    RETURN NEW;
  END IF;

  IF CURRENT_USER NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'Participant ownership requires an authorized server operation.';
  END IF;

  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION public.guard_profile_person_ownership()
  FROM PUBLIC, anon, authenticated;
-- Trigger functions cannot be called as ordinary RPCs. This grants no elevated
-- execution: the guard is invoker-only and ordinary profile edits leave person_id.
GRANT EXECUTE ON FUNCTION public.guard_profile_person_ownership()
  TO authenticated, service_role;

CREATE OR REPLACE TRIGGER profiles_guard_person_ownership
AFTER INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.guard_profile_person_ownership();

-- The server verifies the access token before supplying p_user_id. Only the
-- service role may call this invoker function; it has no elevated owner context.
CREATE OR REPLACE FUNCTION public.claim_ticket_for_user(p_user_id uuid, p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $claim$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ticket public.tickets%ROWTYPE;
  v_consumed integer;
  v_event jsonb;
  v_player jsonb;
BEGIN
  IF CURRENT_USER NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Server-only claim operation.';
  END IF;

  IF p_user_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD01', MESSAGE = 'Invalid claim request.';
  END IF;

  -- One account cannot race two different holders into its ownership pointer.
  -- All callers lock the profile first, then the ticket, in this order.
  SELECT p.* INTO v_profile
  FROM public.profiles AS p
  WHERE p.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD04', MESSAGE = 'Profile not found.';
  END IF;

  SELECT t.* INTO v_ticket
  FROM public.tickets AS t
  WHERE t.claim_token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD01', MESSAGE = 'Invalid or consumed claim token.';
  END IF;
  IF v_ticket.claimed_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD02', MESSAGE = 'Ticket already claimed.';
  END IF;
  -- Wall-clock time matters if lock acquisition waited past token expiry.
  IF v_ticket.claim_token_expires_at IS NOT NULL
     AND v_ticket.claim_token_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD03', MESSAGE = 'Claim token expired.';
  END IF;
  IF v_ticket.holder_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD06', MESSAGE = 'Ticket has no participant.';
  END IF;
  IF v_profile.person_id IS NOT NULL
     AND v_profile.person_id IS DISTINCT FROM v_ticket.holder_id THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD05', MESSAGE = 'Profile already linked.';
  END IF;

  -- The existing unique person/profile index also prevents another account
  -- adopting the same holder through a different valid ticket.
  UPDATE public.profiles
  SET person_id = v_ticket.holder_id
  WHERE id = p_user_id;

  UPDATE public.tickets AS t
  SET claimed_at = pg_catalog.clock_timestamp(),
      claimed_by = p_user_id,
      claim_token_hash = NULL,
      claim_token_created_at = NULL,
      claim_token_expires_at = NULL
  WHERE t.id = v_ticket.id
    AND t.claim_token_hash = p_token_hash
    AND t.claimed_at IS NULL
    AND (t.claim_token_expires_at IS NULL
         OR t.claim_token_expires_at > pg_catalog.clock_timestamp());

  GET DIAGNOSTICS v_consumed = ROW_COUNT;
  IF v_consumed <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'NOD07', MESSAGE = 'Ticket consumption did not succeed.';
  END IF;

  -- Preserve the existing external response shape and do not return raw tokens.
  SELECT pg_catalog.jsonb_build_object(
    'id', e.id, 'name', e.name, 'starts_at', e.starts_at, 'ends_at', e.ends_at
  ) INTO v_event
  FROM public.events AS e WHERE e.id = v_ticket.event_id;

  SELECT pg_catalog.jsonb_build_object(
    'id', p.id, 'first_name', p.first_name, 'last_name', p.last_name, 'email', p.email
  ) INTO v_player
  FROM public.people AS p WHERE p.id = v_ticket.holder_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'ticket', pg_catalog.jsonb_build_object(
      'id', v_ticket.id, 'ticket_number', v_ticket.ticket_number,
      'event', v_event, 'player', v_player
    )
  );
END;
$claim$;

REVOKE ALL ON FUNCTION public.claim_ticket_for_user(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ticket_for_user(uuid, text) TO service_role;

-- Validate effective privileges as well as direct ACLs. Abort the whole
-- transaction rather than silently trusting inherited grants or schema drift.
DO $verify$
DECLARE
  v_role text;
  v_trusted_role text;
  v_column text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_trusted_role IN ARRAY ARRAY['service_role', 'postgres', 'supabase_admin'] LOOP
      IF pg_catalog.pg_has_role(v_role, v_trusted_role, 'MEMBER') THEN
        RAISE EXCEPTION 'Browser role inherits a trusted ownership role.';
      END IF;
    END LOOP;
    FOREACH v_column IN ARRAY ARRAY['id', 'person_id', 'active', 'created_at', 'updated_at'] LOOP
      IF pg_catalog.has_column_privilege(v_role, 'public.profiles', v_column, 'UPDATE') THEN
        RAISE EXCEPTION 'Browser role retains a protected profile UPDATE privilege.';
      END IF;
    END LOOP;
    IF pg_catalog.has_any_column_privilege(v_role, 'public.profiles', 'INSERT') THEN
      RAISE EXCEPTION 'Browser role retains a profile INSERT privilege.';
    END IF;
    IF pg_catalog.has_function_privilege(v_role, 'public.claim_ticket_for_user(uuid,text)', 'EXECUTE')
       OR pg_catalog.has_function_privilege(v_role, 'public.link_my_profile_to_person(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Browser role retains a participant linkage RPC privilege.';
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_attribute AS a
      ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indexrelid = pg_catalog.to_regclass('public.profiles_person_id_unique')
      AND i.indrelid = 'public.profiles'::regclass
      AND i.indisunique AND i.indisvalid AND i.indimmediate
      AND i.indnkeyatts = 1 AND a.attname = 'person_id'
      AND (i.indpred IS NULL OR pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(person_id IS NOT NULL)')
  ) THEN
    RAISE EXCEPTION 'Ownership uniqueness precondition failed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_attribute AS a
      ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indexrelid = pg_catalog.to_regclass('public.tickets_claim_token_hash_unique')
      AND i.indrelid = 'public.tickets'::regclass
      AND i.indisunique AND i.indisvalid AND i.indimmediate
      AND i.indnkeyatts = 1 AND a.attname = 'claim_token_hash'
      AND (i.indpred IS NULL OR pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(claim_token_hash IS NOT NULL)')
  ) THEN
    RAISE EXCEPTION 'Token uniqueness precondition failed.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS r
    WHERE r.rolname IN ('anon', 'authenticated') AND (r.rolsuper OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'Browser role bypasses Row Level Security.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    WHERE c.oid IN ('public.profiles'::regclass, 'public.people'::regclass, 'public.tickets'::regclass)
      AND NOT c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Ownership RLS precondition failed.';
  END IF;
END;
$verify$;

-- Existing self-row RLS, service-role privileges and profile data stay intact.
COMMIT;
