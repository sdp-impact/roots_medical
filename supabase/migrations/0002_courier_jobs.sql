-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent (create or replace /
-- drop + recreate policy). This is also appended verbatim to
-- supabase/schema.sql so fresh installs get it without needing this file.
-- Does not touch 0001_courier_sign_out_precheck.sql.
--
-- What this adds:
--   1. Tightens "deliveries_update" RLS: couriers lose direct table-update
--      rights on deliveries (they never validated status transitions).
--   2. courier_get_assigned_deliveries(p_delivery_id uuid default null) —
--      read a courier's own assigned deliveries (list, or one by id).
--   3. courier_update_delivery_status(p_delivery_id, p_next_status) —
--      the only remaining way a courier can change a delivery's status,
--      validating the transition server-side.

-- 1. Tighten deliveries_update: remove the courier branch.
drop policy if exists "deliveries_update" on deliveries;
create policy "deliveries_update" on deliveries
  for update using (
    auth_role() = 'admin'
    or (auth_role() = 'facility_user' and facility_id = auth_facility_id())
  );

-- 2. Read: a courier's own assigned deliveries.
create or replace function courier_get_assigned_deliveries(p_delivery_id uuid default null)
returns setof jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', d.id,
    'status', d.status,
    'urgency', d.urgency,
    'itemType', d.item_type,
    'itemDescription', d.item_description,
    'pickupName', d.pickup_name,
    'pickupAddress', d.pickup_address,
    'pickupCity', d.pickup_city,
    'pickupState', d.pickup_state,
    'pickupZip', d.pickup_zip,
    'dropoffName', d.dropoff_name,
    'dropoffAddress', d.dropoff_address,
    'dropoffCity', d.dropoff_city,
    'dropoffState', d.dropoff_state,
    'dropoffZip', d.dropoff_zip,
    'recipientName', d.dropoff_contact_name,
    'recipientPhone', d.dropoff_contact_phone,
    'notes', d.special_instructions,
    'scheduledAt', d.requested_pickup_at,
    'assignedAt', (
      select e.created_at
      from delivery_events e
      where e.delivery_id = d.id
        and e.event_type in ('assigned', 'courier_assigned')
      order by e.created_at desc
      limit 1
    ),
    'pickedUpAt', d.picked_up_at,
    'deliveredAt', d.delivered_at,
    'createdAt', d.created_at
  )
  from deliveries d
  join couriers c on c.id = d.assigned_courier_id
  where c.profile_id = auth.uid()
    and (p_delivery_id is null or d.id = p_delivery_id)
  order by
    case d.urgency
      when 'stat' then 0
      when 'priority' then 1
      else 2
    end,
    case d.status
      when 'en_route_to_dropoff' then 0
      when 'picked_up' then 1
      when 'en_route_to_pickup' then 2
      when 'assigned' then 3
      when 'exception' then 4
      when 'delivered' then 5
      when 'cancelled' then 6
      else 7
    end,
    d.updated_at asc;
$$;

revoke execute on function courier_get_assigned_deliveries(uuid) from public;
grant execute on function courier_get_assigned_deliveries(uuid) to authenticated;

-- 3. Write: validated status transitions.
create or replace function courier_update_delivery_status(
  p_delivery_id uuid,
  p_next_status delivery_status
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();

  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER', 'delivery', null);
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id
    and assigned_courier_id = v_courier_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'delivery', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'delivery', null);
  end if;

  if not (
    (v_current_status = 'assigned' and p_next_status = 'en_route_to_pickup')
    or (v_current_status = 'en_route_to_pickup' and p_next_status = 'picked_up')
    or (v_current_status = 'picked_up' and p_next_status = 'en_route_to_dropoff')
    or (v_current_status = 'en_route_to_dropoff' and p_next_status = 'delivered')
  ) then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TRANSITION', 'delivery', null);
  end if;

  update deliveries
  set
    status = p_next_status,
    picked_up_at = case when p_next_status = 'picked_up' then now() else picked_up_at end,
    delivered_at = case when p_next_status = 'delivered' then now() else delivered_at end
  where id = p_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), p_next_status::text, p_next_status);

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'delivery', (
      select jsonb_build_object(
        'id', d.id,
        'status', d.status,
        'urgency', d.urgency,
        'itemType', d.item_type,
        'itemDescription', d.item_description,
        'pickupName', d.pickup_name,
        'pickupAddress', d.pickup_address,
        'pickupCity', d.pickup_city,
        'pickupState', d.pickup_state,
        'pickupZip', d.pickup_zip,
        'dropoffName', d.dropoff_name,
        'dropoffAddress', d.dropoff_address,
        'dropoffCity', d.dropoff_city,
        'dropoffState', d.dropoff_state,
        'dropoffZip', d.dropoff_zip,
        'recipientName', d.dropoff_contact_name,
        'recipientPhone', d.dropoff_contact_phone,
        'notes', d.special_instructions,
        'scheduledAt', d.requested_pickup_at,
        'assignedAt', (
          select e.created_at
          from delivery_events e
          where e.delivery_id = d.id
            and e.event_type in ('assigned', 'courier_assigned')
          order by e.created_at desc
          limit 1
        ),
        'pickedUpAt', d.picked_up_at,
        'deliveredAt', d.delivered_at,
        'createdAt', d.created_at
      )
      from deliveries d
      where d.id = p_delivery_id
    )
  );
end;
$$;

revoke execute on function courier_update_delivery_status(uuid, delivery_status) from public;
grant execute on function courier_update_delivery_status(uuid, delivery_status) to authenticated;
