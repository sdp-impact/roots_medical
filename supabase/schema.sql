-- Roots Medical Courier — Phase 2 production schema
--
-- Run this once against a fresh Supabase project (SQL Editor, or
-- `supabase db execute -f supabase/schema.sql`). Safe to re-run only after
-- dropping the objects it creates — it does not use IF NOT EXISTS on tables.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

create type profile_role as enum ('facility_user', 'courier', 'admin');

create type delivery_status as enum (
  'requested',
  'assigned',
  'en_route_to_pickup',
  'picked_up',
  'en_route_to_dropoff',
  'delivered',
  'exception',
  'cancelled'
);

create type delivery_urgency as enum ('standard', 'priority', 'stat');

create type delivery_item_type as enum (
  'lab_specimen',
  'prescription',
  'medical_supply',
  'documents',
  'other'
);

create type proof_file_type as enum ('photo', 'signature', 'document', 'scan');

create type invoice_status as enum ('draft', 'sent', 'paid', 'overdue', 'void');

-- ---------------------------------------------------------------------------
-- updated_at trigger
-- ---------------------------------------------------------------------------

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table facilities (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  address text not null,
  city text not null,
  state text not null,
  zip text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  billing_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger facilities_set_updated_at
  before update on facilities
  for each row execute function set_updated_at();

create table profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  phone text,
  role profile_role not null default 'facility_user',
  facility_id uuid references facilities (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index profiles_facility_id_idx on profiles (facility_id);
create index profiles_role_idx on profiles (role);

create trigger profiles_set_updated_at
  before update on profiles
  for each row execute function set_updated_at();

create table couriers (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references profiles (id) on delete cascade,
  vehicle_make text,
  vehicle_model text,
  vehicle_plate text,
  active boolean not null default true,
  current_lat double precision,
  current_lng double precision,
  last_location_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger couriers_set_updated_at
  before update on couriers
  for each row execute function set_updated_at();

create table deliveries (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references facilities (id) on delete restrict,
  requested_by uuid not null references profiles (id) on delete restrict,
  assigned_courier_id uuid references couriers (id) on delete set null,

  pickup_name text not null,
  pickup_address text not null,
  pickup_city text not null,
  pickup_state text not null,
  pickup_zip text not null,
  pickup_contact_name text not null,
  pickup_contact_phone text not null,

  dropoff_name text not null,
  dropoff_address text not null,
  dropoff_city text not null,
  dropoff_state text not null,
  dropoff_zip text not null,
  dropoff_contact_name text not null,
  dropoff_contact_phone text not null,

  item_type delivery_item_type not null default 'other',
  item_description text,
  urgency delivery_urgency not null default 'standard',
  status delivery_status not null default 'requested',
  chain_of_custody_required boolean not null default true,
  special_instructions text,

  requested_pickup_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index deliveries_facility_id_idx on deliveries (facility_id);
create index deliveries_assigned_courier_id_idx on deliveries (assigned_courier_id);
create index deliveries_status_idx on deliveries (status);
create index deliveries_created_at_idx on deliveries (created_at desc);

create trigger deliveries_set_updated_at
  before update on deliveries
  for each row execute function set_updated_at();

create table delivery_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries (id) on delete cascade,
  actor_profile_id uuid references profiles (id) on delete set null,
  event_type text not null,
  status delivery_status,
  notes text,
  latitude double precision,
  longitude double precision,
  created_at timestamptz not null default now()
);

create index delivery_events_delivery_id_idx on delivery_events (delivery_id);
create index delivery_events_created_at_idx on delivery_events (created_at);

create table proof_files (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries (id) on delete cascade,
  uploaded_by uuid not null references profiles (id) on delete restrict,
  file_type proof_file_type not null,
  storage_path text not null,
  created_at timestamptz not null default now()
);

create index proof_files_delivery_id_idx on proof_files (delivery_id);

create table exceptions (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries (id) on delete cascade,
  reported_by uuid not null references profiles (id) on delete restrict,
  type text not null,
  description text not null,
  resolved boolean not null default false,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index exceptions_delivery_id_idx on exceptions (delivery_id);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references facilities (id) on delete restrict,
  invoice_number text not null unique,
  status invoice_status not null default 'draft',
  amount_cents integer not null default 0,
  period_start date not null,
  period_end date not null,
  due_date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index invoices_facility_id_idx on invoices (facility_id);

create trigger invoices_set_updated_at
  before update on invoices
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Auth helpers (security definer so RLS policies can read the caller's own
-- profile without recursing back into the profiles policy being evaluated)
-- ---------------------------------------------------------------------------

create or replace function auth_role()
returns profile_role
language sql
stable
security definer
set search_path = public
as $$
  select role from profiles where id = auth.uid();
$$;

create or replace function auth_facility_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select facility_id from profiles where id = auth.uid();
$$;

create or replace function auth_courier_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from couriers where profile_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- New auth.users -> profiles bootstrap
-- ---------------------------------------------------------------------------

create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce((new.raw_user_meta_data ->> 'role')::profile_role, 'facility_user')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table facilities enable row level security;
alter table profiles enable row level security;
alter table couriers enable row level security;
alter table deliveries enable row level security;
alter table delivery_events enable row level security;
alter table proof_files enable row level security;
alter table exceptions enable row level security;
alter table invoices enable row level security;

-- profiles: everyone can read their own profile; admins can read all.
create policy "profiles_select" on profiles
  for select using (id = auth.uid() or auth_role() = 'admin');

create policy "profiles_update_own" on profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

create policy "profiles_admin_write" on profiles
  for insert with check (auth_role() = 'admin');

-- facilities: facility users see their own facility; admins see all.
create policy "facilities_select" on facilities
  for select using (auth_role() = 'admin' or id = auth_facility_id());

create policy "facilities_admin_insert" on facilities
  for insert with check (auth_role() = 'admin');

create policy "facilities_admin_update" on facilities
  for update using (auth_role() = 'admin');

-- couriers: couriers see their own record; admins see all.
create policy "couriers_select" on couriers
  for select using (auth_role() = 'admin' or profile_id = auth.uid());

create policy "couriers_update_own" on couriers
  for update using (profile_id = auth.uid()) with check (profile_id = auth.uid());

create policy "couriers_admin_insert" on couriers
  for insert with check (auth_role() = 'admin');

-- deliveries: facility users see their facility's deliveries, couriers see
-- deliveries assigned to them, admins see all.
create policy "deliveries_select" on deliveries
  for select using (
    auth_role() = 'admin'
    or facility_id = auth_facility_id()
    or assigned_courier_id = auth_courier_id()
  );

create policy "deliveries_insert" on deliveries
  for insert with check (
    auth_role() = 'admin'
    or (auth_role() = 'facility_user' and facility_id = auth_facility_id())
  );

-- Couriers do NOT get a direct-update branch here (unlike the original
-- Phase 2 policy). A raw table UPDATE has no way to validate that a status
-- change is a legal forward transition — only courier_update_delivery_status()
-- can mutate a courier's own delivery, since it is SECURITY DEFINER and
-- enforces the state machine itself before writing.
create policy "deliveries_update" on deliveries
  for update using (
    auth_role() = 'admin'
    or (auth_role() = 'facility_user' and facility_id = auth_facility_id())
  );

-- delivery_events: visible/insertable by anyone who can see the parent delivery.
create policy "delivery_events_select" on delivery_events
  for select using (
    exists (
      select 1 from deliveries d
      where d.id = delivery_events.delivery_id
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

create policy "delivery_events_insert" on delivery_events
  for insert with check (
    exists (
      select 1 from deliveries d
      where d.id = delivery_events.delivery_id
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

-- proof_files: readable by anyone who can see the parent delivery; only the
-- assigned courier or an admin can upload proof.
create policy "proof_files_select" on proof_files
  for select using (
    exists (
      select 1 from deliveries d
      where d.id = proof_files.delivery_id
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

create policy "proof_files_insert" on proof_files
  for insert with check (
    exists (
      select 1 from deliveries d
      where d.id = proof_files.delivery_id
        and (auth_role() = 'admin' or d.assigned_courier_id = auth_courier_id())
    )
  );

-- exceptions: readable by anyone who can see the parent delivery; reportable
-- by anyone tied to that delivery.
create policy "exceptions_select" on exceptions
  for select using (
    exists (
      select 1 from deliveries d
      where d.id = exceptions.delivery_id
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

create policy "exceptions_insert" on exceptions
  for insert with check (
    exists (
      select 1 from deliveries d
      where d.id = exceptions.delivery_id
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

-- invoices: facility users see their own facility's invoices; admins manage all.
create policy "invoices_select" on invoices
  for select using (auth_role() = 'admin' or facility_id = auth_facility_id());

create policy "invoices_admin_insert" on invoices
  for insert with check (auth_role() = 'admin');

create policy "invoices_admin_update" on invoices
  for update using (auth_role() = 'admin');

-- ---------------------------------------------------------------------------
-- Courier sign-out precheck
-- ---------------------------------------------------------------------------
--
-- A courier must not be able to sign out while deliveries assigned to them
-- are still open. The client calls this via
-- `supabase.rpc('courier_sign_out_precheck')` before calling
-- `auth.signOut()`.
--
-- The "has open deliveries" case is expected, everyday data, not a failure —
-- it is returned as a structured jsonb result:
--   { "canSignOut": boolean, "activeDeliveries": integer, "accountActive": boolean|null }
-- `accountActive` mirrors `couriers.active` — whether the courier's account
-- is enabled, NOT whether they are currently online/accepting jobs. There is
-- no live-availability column on this schema; do not present this field to
-- users as "Online"/"Offline". A real is_online concept, if built later,
-- should be a separate column.
--
-- Any *unexpected* failure (missing table, permission error, etc.) still
-- propagates as a normal Postgres/PostgREST error, since nothing here
-- catches exceptions — only the expected outcome is represented as data.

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

-- ---------------------------------------------------------------------------
-- Courier jobs: read
-- ---------------------------------------------------------------------------
--
-- "Active delivery" is defined identically here and in
-- courier_sign_out_precheck(): status not in ('delivered', 'cancelled').
-- The client mirrors this as ACTIVE_DELIVERY_STATUSES in
-- src/lib/deliveryDisplay.ts. If a new terminal status is ever added to
-- delivery_status, update all three places together.
--
-- SECURITY INVOKER (the default — no `security definer` below) is
-- deliberate: the existing "deliveries_select" RLS policy already lets a
-- courier read rows where assigned_courier_id = auth_courier_id(), so this
-- function needs no elevated privilege, just a resolved auth.uid(). It
-- returns a curated, courier-appropriate projection (not `select *`) so
-- facility/admin-only columns (facility_id, requested_by,
-- chain_of_custody_required, etc.) are never sent to the courier client.
--
-- p_delivery_id is optional: omitted, it returns every delivery assigned to
-- the caller (Jobs list); supplied, it returns that one row only if it
-- belongs to the caller — this is also how the delivery-details screen
-- verifies ownership server-side rather than trusting the route param.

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

-- ---------------------------------------------------------------------------
-- Courier jobs: status transitions
-- ---------------------------------------------------------------------------
--
-- The only valid forward path on this schema's delivery_status enum, since
-- there is no distinct "accepted" state separate from "assigned":
--   assigned -> en_route_to_pickup -> picked_up -> en_route_to_dropoff -> delivered
-- Any other requested transition (skipped, reversed, sideways, or starting
-- from/landing on 'requested', 'exception', 'delivered', or 'cancelled') is
-- rejected. This function is SECURITY DEFINER because the "deliveries_update"
-- RLS policy intentionally no longer has a courier branch — this is the only
-- path by which a courier can change a delivery's status, and it validates
-- the transition itself rather than trusting the caller.
--
-- Expected rejections are returned as structured data with a stable
-- `errorCode`, not raised, so the client never has to parse error text:
--   NOT_A_COURIER      — caller has no couriers row
--   DELIVERY_NOT_FOUND — delivery doesn't exist or isn't assigned to caller
--   DELIVERY_LOCKED    — delivery is already delivered/cancelled
--   INVALID_TRANSITION — requested transition isn't in the allowed path
-- Truly unexpected failures (bad enum value, connection issue, etc.) still
-- propagate as a normal Postgres/PostgREST error.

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

-- ---------------------------------------------------------------------------
-- Admin courier assignment (atomic)
-- ---------------------------------------------------------------------------
--
-- Replaces the two separate client-side calls (update deliveries, then
-- insert delivery_events) the admin app previously made — a failure between
-- the two could leave a delivery assigned with no corresponding audit event.
-- One RPC call is one PostgREST transaction, so this is atomic by
-- construction; no explicit BEGIN/COMMIT is needed.
--
-- SECURITY INVOKER (default, no `security definer` below) is deliberate:
-- an admin already has direct UPDATE/INSERT rights on deliveries/
-- delivery_events via RLS, so this function needs no elevated privilege —
-- it exists for atomicity and a clean structured-rejection contract, not to
-- grant access the caller doesn't already have. The explicit `auth_role() =
-- 'admin'` check gives a friendly NOT_AUTHORIZED result instead of letting
-- a non-admin's write silently no-op under RLS.
--
-- Distinguishes a fresh assignment from a reassignment (previous
-- assigned_courier_id was non-null and different) and records that
-- distinction as the event_type, so the courier who lost the delivery has a
-- corresponding 'courier_reassigned' row (even though, per the Realtime
-- limitation documented in src/lib/realtime.ts, they are not pushed a live
-- event for it — they discover the removal via reconciliation).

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

-- ---------------------------------------------------------------------------
-- Realtime publication
-- ---------------------------------------------------------------------------
--
-- Enables Postgres Changes for the two tables the live dispatch phase
-- subscribes to. Existing RLS policies on both tables continue to govern
-- which rows each connected client actually receives — adding a table to
-- this publication does not bypass row level security. Guarded with an
-- existence check so this migration can be re-run safely (ALTER
-- PUBLICATION ... ADD TABLE errors if the table is already a member).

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
