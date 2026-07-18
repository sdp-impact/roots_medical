-- Inactive-courier availability gate.
--
-- Does NOT modify 0001-0010. Also appended verbatim to supabase/schema.sql.
-- Idempotent (create or replace) — safe to re-run.
--
-- ---------------------------------------------------------------------------
-- What this closes
-- ---------------------------------------------------------------------------
--
-- courier_set_availability() (Phase 8; hardened to SECURITY DEFINER in
-- 0009) restricts self-service to 'available'/'break' and blocks
-- 'available' only when the courier already has an active delivery
-- (ALREADY_BUSY). It never checked couriers.active. Combined with 0010
-- (which creates new/backfilled courier rows with active = false, pending
-- administrative review), a courier in that state could tap "Set
-- Available" and succeed — leaving availability_status = 'available' on an
-- account nobody has activated yet. Nothing client-side caught this either:
-- the Profile screen's Availability card only ever fetched
-- availability_status, never active.
--
-- This migration closes the gap server-side (the authoritative fix) and is
-- paired with a client-side change (fetchOwnAvailability() now also reads
-- active; app/courier/profile.tsx disables "Set Available" and shows an
-- "Account inactive" notice when active = false) — see
-- docs/PHASE_8_REGRESSION_REPORT.md, docs/BUSINESS_RULES.md, and
-- docs/DATABASE_API_REFERENCE.md for the full picture.
--
-- Deliberately unchanged / out of scope:
--   - 'break' remains selectable regardless of `active` — it does not make
--     a courier dispatchable, so gating it would be scope beyond the
--     reported problem.
--   - admin_set_courier_availability() (the admin override) is untouched —
--     an admin can still set any courier, active or not, to any of the
--     four states directly.
--   - recompute_courier_availability(), assignment/reassignment RPCs and
--     their courier-eligibility filtering (already excludes active = false
--     via fetchActiveCouriers()'s `.eq('active', true)`), and every RLS
--     policy are untouched.
--   - No mobile UI for changing couriers.active is added anywhere.
--     Activation remains a Supabase/manual administrative action until the
--     web Admin/Operations Portal exists.

create or replace function courier_set_availability(p_status courier_availability_status)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_active boolean;
  v_active_count integer;
begin
  -- Authorization: the target row is resolved solely from the caller's own
  -- auth.uid() -> couriers.profile_id — there is no courier-id parameter a
  -- caller could substitute another courier's id into, so this function can
  -- only ever act on the caller's own row (unchanged from 0009).
  select id, active into v_courier_id, v_active from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER');
  end if;

  if p_status not in ('available', 'break') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_STATUS');
  end if;

  if p_status = 'available' then
    -- NULL-safe: `v_active is not true` catches both `false` and an
    -- unexpected NULL (couriers.active is `not null default true`, so NULL
    -- shouldn't occur in practice, but the check does not rely on that
    -- constraint holding). Checked before ALREADY_BUSY, so an inactive
    -- courier who somehow also has an active delivery still gets the more
    -- fundamental ACCOUNT_INACTIVE rejection.
    if v_active is not true then
      return jsonb_build_object('success', false, 'errorCode', 'ACCOUNT_INACTIVE');
    end if;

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
