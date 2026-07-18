-- Phase 8 regression fix: restore admin_assign_courier_to_delivery() and
-- courier_set_availability() to working order.
--
-- Does NOT modify 0001-0008. Incremental, idempotent (create or replace +
-- revoke/grant — safe to re-run). Also appended verbatim to
-- supabase/schema.sql. Changes no RLS policy, no table, no other RPC, and
-- does not widen any grant beyond what 0008 already intended.
--
-- ---------------------------------------------------------------------------
-- Root cause
-- ---------------------------------------------------------------------------
--
-- 0008_operations_administration.sql added two internal helpers,
-- write_audit_log() and recompute_courier_availability(), both SECURITY
-- DEFINER with EXECUTE revoked from public/anon/authenticated and never
-- granted back to any role. That's correct by design *only* when every
-- caller is itself SECURITY DEFINER, because a SECURITY DEFINER function's
-- body runs as the function's owner — so a nested call from inside one
-- DEFINER function to another needs no separate grant; the owner implicitly
-- has EXECUTE on functions it owns regardless of REVOKE.
--
-- Every Phase 8 RPC that calls these helpers followed that pattern except
-- two, which were left SECURITY INVOKER (relying on RLS for their write
-- authorization instead, per the original 0008 rationale that "an admin/
-- courier already has the necessary rights via RLS"):
--   - admin_assign_courier_to_delivery(uuid, uuid, text) — calls
--     write_audit_log() once and recompute_courier_availability() twice.
--   - courier_set_availability(courier_availability_status) — calls
--     write_audit_log() once.
--
-- Under SECURITY INVOKER, a nested function call executes as the actual
-- calling Postgres role — which for every real caller through PostgREST is
-- `authenticated`. That role has no EXECUTE grant on either helper, so both
-- RPCs raised "permission denied for function write_audit_log" (or
-- recompute_courier_availability) on every single call, in a fully
-- committed transaction that then rolled back entirely. This broke courier
-- assignment/reassignment (core dispatch, working since Phase 5) and the
-- new Phase 8 courier availability self-service toggle, unconditionally.
--
-- ---------------------------------------------------------------------------
-- Fix
-- ---------------------------------------------------------------------------
--
-- Convert both RPCs to SECURITY DEFINER, matching every other Phase 8 write
-- RPC in this schema. Their nested helper calls then execute as the
-- function owner and succeed without needing to expose either helper to
-- `authenticated` or `anon` — write_audit_log()/recompute_courier_
-- availability() remain internal-only, exactly as 0008 intended. This is
-- the smallest change that closes the gap: no new table, no new RPC, no
-- change to any other function.
--
-- Because SECURITY DEFINER bypasses RLS, each function's own explicit
-- checks now have to fully replace what RLS was previously providing as a
-- redundant backstop. Verified below, not assumed:
--
--   admin_assign_courier_to_delivery():
--     - Existing checks preserved verbatim: NOT_AUTHORIZED (admin only),
--       DELIVERY_NOT_FOUND, DELIVERY_LOCKED (blocks delivered/cancelled —
--       a completed or cancelled delivery can still not be reassigned),
--       COURIER_NOT_FOUND, the optional (not required) reassignment
--       reason, the courier_assigned/courier_reassigned delivery_events
--       write, the audit_log write, and recompute for both the outgoing
--       and incoming courier.
--     - Hardened: `auth_role() <> 'admin'` is changed to `auth_role() is
--       distinct from 'admin'`. Plain `<>` is NULL-unsafe — SQL evaluates
--       `NULL <> 'admin'` to NULL, and a plpgsql `IF NULL THEN` is treated
--       as false, silently skipping the NOT_AUTHORIZED branch. `auth_role()`
--       only returns NULL when the caller's `auth.uid()` has no matching
--       `profiles` row (profiles.role is NOT NULL — see schema.sql — so
--       every real profile has a role; the gap is specifically an
--       orphaned/deleted-profile auth session). Under SECURITY INVOKER this
--       was harmless: RLS's own admin-only branch on `deliveries`/
--       `delivery_events` independently rejected any non-admin write
--       regardless of what the explicit check did. Under SECURITY DEFINER
--       that backstop is gone, so this is closed as part of the same
--       change, not left as a new latent hole. `IS DISTINCT FROM` treats
--       NULL as *not* admin, closing the gap. This schema has no
--       "admin disabled" concept (profiles has no active/enabled column —
--       see schema.sql) — role = 'admin' is the entirety of what "active
--       admin" means here.
--     - No new privilege is granted: an admin already had unconditional
--       select/update/insert on deliveries/delivery_events via RLS before
--       this change (see the "deliveries_update"/"delivery_events_insert"
--       policies' admin branches in schema.sql) — SECURITY DEFINER simply
--       means the function's own already-admin-gated logic now performs
--       those same writes directly instead of relying on RLS to also agree.
--       A non-admin caller is still rejected before any table is touched.
--
--   courier_set_availability():
--     - Existing checks preserved verbatim: NOT_A_COURIER (already
--       NULL-safe — uses `IS NULL`, not `<>`), INVALID_STATUS (still only
--       'available'/'break' — a courier can never request 'busy', which
--       stays purely computed, or 'offline', which stays admin-only via
--       admin_set_courier_availability), ALREADY_BUSY (still blocks
--       'available' while an active delivery is assigned), and the
--       audit_log write.
--     - No hardening needed: the target courier row is derived exclusively
--       from `select id from couriers where profile_id = auth.uid()` —
--       there is no courier-id parameter a caller could substitute another
--       courier's id into. This function could only ever act on the
--       caller's own row, identically under SECURITY INVOKER or SECURITY
--       DEFINER; RLS's "couriers_update_own" policy was never the only
--       thing preventing cross-courier writes here, so removing it from the
--       path changes nothing about who can be affected.
--
-- ---------------------------------------------------------------------------
-- What is NOT changed
-- ---------------------------------------------------------------------------
--
-- write_audit_log() and recompute_courier_availability() themselves are
-- untouched — still SECURITY DEFINER, still revoked from public/anon/
-- authenticated with no grant back to any role (reaffirmed, not altered,
-- below, purely so this migration's final grant surface is verifiable from
-- this file alone). No RLS policy is modified. No other RPC is modified.
-- Every other secondary hypothesis from the regression audit is explicitly
-- out of scope for this migration.

-- ---------------------------------------------------------------------------
-- admin_assign_courier_to_delivery — SECURITY DEFINER, hardened auth check
-- ---------------------------------------------------------------------------
create or replace function admin_assign_courier_to_delivery(
  p_delivery_id uuid,
  p_courier_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current_status delivery_status;
  v_previous_courier_id uuid;
  v_courier_name text;
  v_next_status delivery_status;
  v_is_reassignment boolean;
  v_notes text;
begin
  if auth_role() is distinct from 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'delivery', null);
  end if;

  select status, assigned_courier_id
  into v_current_status, v_previous_courier_id
  from deliveries
  where id = p_delivery_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'delivery', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'delivery', null);
  end if;

  select p.full_name
  into v_courier_name
  from couriers c
  join profiles p on p.id = c.profile_id
  where c.id = p_courier_id;

  if v_courier_name is null then
    return jsonb_build_object('success', false, 'errorCode', 'COURIER_NOT_FOUND', 'delivery', null);
  end if;

  v_is_reassignment := v_previous_courier_id is not null and v_previous_courier_id <> p_courier_id;

  v_next_status := case
    when v_current_status = 'requested' then 'assigned'::delivery_status
    else v_current_status
  end;

  update deliveries
  set assigned_courier_id = p_courier_id, status = v_next_status
  where id = p_delivery_id;

  v_notes := case when v_is_reassignment then 'Reassigned to ' || v_courier_name else 'Assigned to ' || v_courier_name end;
  if p_reason is not null and length(trim(p_reason)) > 0 then
    v_notes := v_notes || ' — ' || trim(p_reason);
  end if;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (
    p_delivery_id,
    auth.uid(),
    case when v_is_reassignment then 'courier_reassigned' else 'courier_assigned' end,
    v_next_status,
    v_notes
  );

  perform write_audit_log(
    case when v_is_reassignment then 'delivery_reassigned' else 'delivery_assigned' end,
    'delivery', p_delivery_id,
    jsonb_build_object('courierId', v_previous_courier_id),
    jsonb_build_object('courierId', p_courier_id, 'reason', p_reason)
  );

  perform recompute_courier_availability(v_previous_courier_id);
  perform recompute_courier_availability(p_courier_id);

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'delivery', (select to_jsonb(d) from deliveries d where d.id = p_delivery_id)
  );
end;
$$;

revoke execute on function admin_assign_courier_to_delivery(uuid, uuid, text) from public;
grant execute on function admin_assign_courier_to_delivery(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- courier_set_availability — SECURITY DEFINER, self-scoping unchanged
-- ---------------------------------------------------------------------------
create or replace function courier_set_availability(p_status courier_availability_status)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_active_count integer;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER');
  end if;

  if p_status not in ('available', 'break') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_STATUS');
  end if;

  if p_status = 'available' then
    select count(*) into v_active_count
    from deliveries
    where assigned_courier_id = v_courier_id
      and status in ('assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_dropoff', 'exception');

    if v_active_count > 0 then
      return jsonb_build_object('success', false, 'errorCode', 'ALREADY_BUSY');
    end if;
  end if;

  update couriers set availability_status = p_status where id = v_courier_id;

  perform write_audit_log(
    'courier_availability_changed', 'courier', v_courier_id,
    null, jsonb_build_object('status', p_status)
  );

  return jsonb_build_object('success', true, 'errorCode', null, 'status', p_status);
end;
$$;

revoke execute on function courier_set_availability(courier_availability_status) from public;
grant execute on function courier_set_availability(courier_availability_status) to authenticated;

-- ---------------------------------------------------------------------------
-- Reaffirm helper privacy — unchanged from 0008, restated here so this
-- migration's full grant surface is verifiable from this file alone.
-- write_audit_log() and recompute_courier_availability() remain reachable
-- only from inside another SECURITY DEFINER function; neither is granted to
-- anon or authenticated by this or any prior migration.
-- ---------------------------------------------------------------------------
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from public;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from anon;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from authenticated;

revoke execute on function recompute_courier_availability(uuid) from public;
revoke execute on function recompute_courier_availability(uuid) from anon;
revoke execute on function recompute_courier_availability(uuid) from authenticated;
