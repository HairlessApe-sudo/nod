-- NOT RUN. Requires a separately approved LOCAL synthetic Supabase environment
-- with the reviewed migration already applied. Never run against a hosted DB.
-- Assignment 05 supersedes the earlier cloud-test suggestion; no cloud setup.
-- This file neither applies migrations nor loads application environment files.
-- Operator must supply: -v nod_isolated_test_approved=APPROVED_ISOLATED_TEST_ONLY
\set ON_ERROR_STOP on
\if :{?nod_isolated_test_approved}
\else
  \echo 'Refusing database tests without isolated-environment approval.'
  \quit 3
\endif
SELECT :'nod_isolated_test_approved' = 'APPROVED_ISOLATED_TEST_ONLY' AS nod_test_gate \gset
\if :nod_test_gate
\else
  \echo 'Refusing database tests without isolated-environment approval.'
  \quit 3
\endif

-- Marker must be established only during separately approved LOCAL bootstrap.
-- The launcher does not inject it and production must never receive this marker.
DO $local_guard$
BEGIN
  IF current_setting('nod.test_environment', true) IS DISTINCT FROM 'synthetic-local' THEN
    RAISE EXCEPTION 'Refusing fixtures: synthetic local database marker is absent.';
  END IF;
END;
$local_guard$;

BEGIN;
SET LOCAL statement_timeout = '20s';
SET LOCAL lock_timeout = '5s';

-- Synthetic fixtures only. No real login, payment, fulfillment or email calls.
-- All table changes roll back. Identity sequences may still advance: isolation
-- is required even though the final statement is ROLLBACK.
DO $fixtures$
DECLARE
  a uuid := pg_catalog.gen_random_uuid();
  b uuid := pg_catalog.gen_random_uuid();
  pa uuid := pg_catalog.gen_random_uuid();
  pb uuid := pg_catalog.gen_random_uuid();
  pc uuid := pg_catalog.gen_random_uuid();
  ev uuid;
  tt uuid;
  ord uuid;
  item uuid;
  oh uuid;
  tid uuid;
  n integer;
BEGIN
  PERFORM pg_catalog.set_config('nod.test.actor', a::text, true);
  PERFORM pg_catalog.set_config('nod.test.other_actor', b::text, true);
  PERFORM pg_catalog.set_config('nod.test.person', pa::text, true);
  PERFORM pg_catalog.set_config('nod.test.other_person', pb::text, true);
  INSERT INTO auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (a, a::text || '@example.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (b, b::text || '@example.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now());
  IF (SELECT count(*) FROM public.profiles WHERE id IN (a, b) AND person_id IS NULL) <> 2 THEN
    RAISE EXCEPTION 'Signup trigger did not create unlinked profiles.';
  END IF;

  INSERT INTO public.people (id, first_name, last_name)
  VALUES (pa, 'NOD fixture', 'A'), (pb, 'NOD fixture', 'B'), (pc, 'NOD fixture', 'C');
  UPDATE public.profiles SET person_id = pb WHERE id = b;
  INSERT INTO public.events (name, slug, starts_at)
  VALUES ('NOD ownership fixture', 'ownership-fixture-' || a::text, now() + interval '1 day') RETURNING id INTO ev;
  INSERT INTO public.ticket_types (event_id, name, price_cents)
  VALUES (ev, 'Fixture', 100) RETURNING id INTO tt;
  INSERT INTO public.orders (customer_email)
  VALUES (a::text || '@example.invalid') RETURNING id INTO ord;
  INSERT INTO public.order_items (order_id, ticket_type_id, quantity, unit_price_cents)
  VALUES (ord, tt, 4, 100) RETURNING id INTO item;
  FOR n IN 1..4 LOOP
    INSERT INTO public.order_holders (order_id, order_item_id, sequence_number, first_name, last_name)
    VALUES (ord, item, n, 'NOD fixture', n::text) RETURNING id INTO oh;
    INSERT INTO public.tickets (
      order_id, order_item_id, ticket_type_id, event_id, holder_id,
      holder_first_name, holder_last_name, order_holder_id,
      claim_token_hash, claim_token_created_at, claim_token_expires_at
    ) VALUES (
      ord, item, tt, ev, CASE n WHEN 1 THEN pa WHEN 2 THEN pb ELSE pc END,
      'NOD fixture', n::text, oh,
      repeat(chr(96 + n), 64), now(),
      CASE n WHEN 4 THEN now() - interval '1 hour' ELSE now() + interval '1 hour' END
    ) RETURNING id INTO tid;
    PERFORM pg_catalog.set_config('nod.test.ticket_' || n::text, tid::text, true);
  END LOOP;
END;
$fixtures$;

SELECT set_config('request.jwt.claim.sub', current_setting('nod.test.actor'), true),
       set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('nod.test.actor'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $browser$
DECLARE
  a uuid := current_setting('nod.test.actor')::uuid;
  n integer;
BEGIN
  UPDATE public.profiles SET full_name = 'Synthetic edit', phone = 'fixture' WHERE id = a;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Ordinary profile update failed.'; END IF;

  BEGIN
    UPDATE public.profiles SET person_id = current_setting('nod.test.other_person')::uuid WHERE id = a;
    RAISE EXCEPTION 'Direct participant assignment unexpectedly succeeded.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles (id, person_id) VALUES (a, current_setting('nod.test.person')::uuid);
    RAISE EXCEPTION 'Browser profile insertion unexpectedly succeeded.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.link_my_profile_to_person(current_setting('nod.test.other_person')::uuid);
    RAISE EXCEPTION 'UUID-only linkage unexpectedly succeeded.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('a', 64));
    RAISE EXCEPTION 'Browser invoked the service-only claim function.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF EXISTS (SELECT 1 FROM public.people WHERE id IN (current_setting('nod.test.person')::uuid, current_setting('nod.test.other_person')::uuid))
     OR EXISTS (SELECT 1 FROM public.tickets WHERE id IN (current_setting('nod.test.ticket_1')::uuid, current_setting('nod.test.ticket_2')::uuid)) THEN
    RAISE EXCEPTION 'Unlinked account can read participant/ticket fixtures.';
  END IF;
  UPDATE public.profiles SET full_name = 'Forbidden cross-user edit' WHERE id = current_setting('nod.test.other_actor')::uuid;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'Cross-user profile edit succeeded.'; END IF;
END;
$browser$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $claims$
DECLARE
  a uuid := current_setting('nod.test.actor')::uuid;
  result jsonb;
BEGIN
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('f', 64));
    RAISE EXCEPTION 'Invalid token unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE 'NOD01' THEN NULL;
  END;
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('d', 64));
    RAISE EXCEPTION 'Expired token unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE 'NOD03' THEN NULL;
  END;
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('b', 64));
    RAISE EXCEPTION 'Existing account ownership was stolen.';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF (SELECT person_id FROM public.profiles WHERE id = a) IS NOT NULL THEN
    RAISE EXCEPTION 'Failed claim changed the ownership pointer.';
  END IF;
  result := public.claim_ticket_for_user(a, repeat('a', 64));
  IF result->>'success' IS DISTINCT FROM 'true'
     OR result #>> '{ticket,id}' IS DISTINCT FROM current_setting('nod.test.ticket_1') THEN
    RAISE EXCEPTION 'Valid claim response changed.';
  END IF;
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('a', 64));
    RAISE EXCEPTION 'Consumed token unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE 'NOD01' THEN NULL;
  END;
  BEGIN
    PERFORM public.claim_ticket_for_user(a, repeat('c', 64));
    RAISE EXCEPTION 'Existing account was reassigned to another participant.';
  EXCEPTION WHEN SQLSTATE 'NOD05' THEN NULL;
  END;
END;
$claims$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $visibility$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.people WHERE id = current_setting('nod.test.person')::uuid)
     OR NOT EXISTS (SELECT 1 FROM public.tickets WHERE id = current_setting('nod.test.ticket_1')::uuid AND claimed_by = current_setting('nod.test.actor')::uuid AND claim_token_hash IS NULL) THEN
    RAISE EXCEPTION 'Legitimate claimed participant/ticket is not visible.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.people WHERE id = current_setting('nod.test.other_person')::uuid)
     OR EXISTS (SELECT 1 FROM public.tickets WHERE id = current_setting('nod.test.ticket_2')::uuid) THEN
    RAISE EXCEPTION 'Cross-user participant/ticket is visible after claiming.';
  END IF;
END;
$visibility$;
RESET ROLE;
DO $preservation$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = current_setting('nod.test.other_actor')::uuid AND person_id = current_setting('nod.test.other_person')::uuid)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = current_setting('nod.test.actor')::uuid AND full_name = 'Synthetic edit' AND phone = 'fixture') THEN
    RAISE EXCEPTION 'Existing linkage or ordinary profile edit was lost.';
  END IF;
END;
$preservation$;
ROLLBACK;
\echo 'Isolated participant ownership assertions passed; fixture rows rolled back.'
