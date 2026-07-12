-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — `create or replace function` is idempotent. This is also
-- appended verbatim to supabase/schema.sql so fresh installs get it without
-- needing this file.
--
-- Revision 3: renamed the `online` field to `accountActive`. It mirrors
-- `couriers.active` — whether the courier's account is enabled, NOT whether
-- they are currently online/accepting jobs. There is no live-availability
-- column on this schema; do not present this field to users as
-- "Online"/"Offline". If a real online/offline concept is built later, it
-- should be a separate column, not a repurposing of `active`.
--
-- Revision 2 returned a structured jsonb result instead of raising for the
-- expected "has active deliveries" case. If you already ran revision 1
-- (which raised 'ACTIVE_DELIVERIES_EXIST'), re-running this file replaces
-- that function definition in place.

create or replace function courier_sign_out_precheck()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_active_deliveries integer;
  v_account_active boolean;
begin
  select count(*)
  into v_active_deliveries
  from deliveries d
  join couriers c on c.id = d.assigned_courier_id
  where c.profile_id = auth.uid()
    and d.status not in ('delivered', 'cancelled');

  select active
  into v_account_active
  from couriers
  where profile_id = auth.uid();

  return jsonb_build_object(
    'canSignOut', v_active_deliveries = 0,
    'activeDeliveries', v_active_deliveries,
    'accountActive', v_account_active
  );
end;
$$;

revoke execute on function courier_sign_out_precheck() from public;
grant execute on function courier_sign_out_precheck() to authenticated;
