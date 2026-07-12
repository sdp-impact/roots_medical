-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent (create or replace /
-- existence-checked publication membership). This is also appended
-- verbatim to supabase/schema.sql so fresh installs get it without needing
-- this file. Does not touch 0001 or 0002.
--
-- What this adds:
--   1. admin_assign_courier_to_delivery(p_delivery_id, p_courier_id) —
--      atomic replacement for the two separate client-side calls the admin
--      app previously made (update deliveries, then insert delivery_events).
--   2. Adds `deliveries` and `delivery_events` to the `supabase_realtime`
--      publication, enabling Postgres Changes subscriptions on both tables.
--      Existing RLS policies continue to govern which rows each client
--      actually receives.
--
-- Assumes the `supabase_realtime` publication already exists (Supabase
-- creates this automatically on every project). If your project is missing
-- it for some reason, create it first:
--   create publication supabase_realtime;

-- 1. Atomic assignment/reassignment RPC.
create or replace function admin_assign_courier_to_delivery(
  p_delivery_id uuid,
  p_courier_id uuid
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_current_status delivery_status;
  v_previous_courier_id uuid;
  v_courier_name text;
  v_next_status delivery_status;
begin
  if auth_role() <> 'admin' then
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

  v_next_status := case
    when v_current_status = 'requested' then 'assigned'::delivery_status
    else v_current_status
  end;

  update deliveries
  set assigned_courier_id = p_courier_id, status = v_next_status
  where id = p_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (
    p_delivery_id,
    auth.uid(),
    case
      when v_previous_courier_id is not null and v_previous_courier_id <> p_courier_id
      then 'courier_reassigned'
      else 'courier_assigned'
    end,
    v_next_status,
    case
      when v_previous_courier_id is not null and v_previous_courier_id <> p_courier_id
      then 'Reassigned to ' || v_courier_name
      else 'Assigned to ' || v_courier_name
    end
  );

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'delivery', (select to_jsonb(d) from deliveries d where d.id = p_delivery_id)
  );
end;
$$;

revoke execute on function admin_assign_courier_to_delivery(uuid, uuid) from public;
grant execute on function admin_assign_courier_to_delivery(uuid, uuid) to authenticated;

-- 2. Realtime publication membership.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'deliveries'
  ) then
    alter publication supabase_realtime add table public.deliveries;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'delivery_events'
  ) then
    alter publication supabase_realtime add table public.delivery_events;
  end if;
end $$;
