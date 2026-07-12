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

  -- Proof-of-delivery verification (Phase 6). 1:1 with the delivery, so
  -- these live here rather than in a separate sidecar table.
  courier_confirmed boolean not null default false,
  recipient_name text,
  delivery_notes text,
  proof_verified_at timestamptz,
  proof_verified_by uuid references profiles (id) on delete set null,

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
  storage_path text not null unique,
  -- Nullable at the column level so pre-Phase-6 rows (none expected on a
  -- fresh install, but kept consistent with the incremental migration)
  -- don't violate NOT NULL; every Phase 6 write always supplies both.
  mime_type text check (mime_type is null or mime_type in ('image/jpeg', 'image/png')),
  file_size_bytes bigint check (file_size_bytes is null or (file_size_bytes > 0 and file_size_bytes <= 10485760)),
  -- Photo/signature metadata (Phase 6.1). Client-supplied and
  -- bounds-validated, not independently re-derived server-side — see the
  -- comment on courier_finalize_proof_upload() for why. orientation is the
  -- one field genuinely derived server-side, computed from width/height.
  width integer check (width is null or (width > 0 and width <= 10000)),
  height integer check (height is null or (height > 0 and height <= 10000)),
  orientation text check (orientation is null or orientation in ('portrait', 'landscape', 'square')),
  image_hash text check (image_hash is null or image_hash ~ '^[a-f0-9]{64}$'),
  -- Retention (Phase 6.1): never set by application code yet — reserved for
  -- a future archival workflow. Proof files are never hard-deleted once a
  -- delivery is verified; see docs/SECURITY_GUIDE.md.
  archived boolean not null default false,
  archived_at timestamptz,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index proof_files_delivery_id_idx on proof_files (delivery_id);
create index proof_files_file_type_idx on proof_files (file_type);
create index proof_files_created_at_idx on proof_files (created_at);

-- At most one signature per delivery — explicit versioning is not
-- implemented this phase; courier_finalize_proof_upload() deletes any prior
-- signature row before inserting a new one, and this index is the DB-level
-- backstop for that rule.
create unique index proof_files_one_signature_per_delivery
  on proof_files (delivery_id)
  where file_type = 'signature';

-- At most 10 photos per delivery (Phase 6.1). A plain CHECK constraint
-- can't express a cross-row rule, so this is a trigger — the RPC-level
-- count check in courier_finalize_proof_upload() is the primary UX path
-- (returns a structured PHOTO_LIMIT_REACHED error); this is the DB-level
-- backstop, the same "belt and suspenders" pattern as the mime/size CHECK
-- constraints above alongside their own RPC-level validation.
create or replace function enforce_proof_photo_limit()
returns trigger
language plpgsql
as $$
declare
  v_count integer;
begin
  if new.file_type = 'photo' then
    select count(*) into v_count from proof_files where delivery_id = new.delivery_id and file_type = 'photo';
    if v_count >= 10 then
      raise exception 'PHOTO_LIMIT_REACHED' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

create trigger proof_files_photo_limit
  before insert on proof_files
  for each row execute function enforce_proof_photo_limit();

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
-- The valid forward path on this schema's delivery_status enum, since there
-- is no distinct "accepted" state separate from "assigned":
--   assigned -> en_route_to_pickup -> picked_up -> en_route_to_dropoff
-- Note this function stops at en_route_to_dropoff. The final leg to
-- 'delivered' is deliberately NOT handled here — it happens exclusively
-- through courier_verify_proof_and_mark_delivered() (Phase 6, below), which
-- enforces the proof-of-delivery requirement. Any other requested
-- transition (skipped, reversed, sideways, or starting from/landing on
-- 'requested', 'exception', 'delivered', or 'cancelled') is rejected. This
-- function is SECURITY DEFINER because the "deliveries_update" RLS policy
-- intentionally has no courier branch — this and
-- courier_verify_proof_and_mark_delivered are the only paths by which a
-- courier can change a delivery's status, and each validates its own
-- transition rather than trusting the caller.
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
  ) then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TRANSITION', 'delivery', null);
  end if;

  update deliveries
  set
    status = p_next_status,
    picked_up_at = case when p_next_status = 'picked_up' then now() else picked_up_at end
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
-- Proof of delivery (Phase 6)
-- ---------------------------------------------------------------------------
--
-- Storage: private bucket, path convention {deliveryId}/{proofType}/{uuid}.
-- {ext} — never a recipient name, phone number, or address. RLS on
-- storage.objects mirrors deliveries visibility exactly (courier: own
-- assigned deliveries; facility: own facility; admin: all).

insert into storage.buckets (id, name, public)
values ('delivery-proofs', 'delivery-proofs', false)
on conflict (id) do nothing;

-- storage.objects is a Supabase-managed table, owned by supabase_storage_admin
-- on hosted Supabase — RLS is already enabled on it by Supabase itself, and a
-- migration running as a non-owner role cannot ALTER TABLE it (fails with
-- "must be owner of table objects", 42501). Only CREATE POLICY is needed
-- (and permitted) here; do not attempt to enable/disable/force RLS or change
-- ownership on storage.objects or storage.buckets.

drop policy if exists "delivery_proofs_courier_insert" on storage.objects;
create policy "delivery_proofs_courier_insert" on storage.objects
  for insert
  with check (
    bucket_id = 'delivery-proofs'
    and exists (
      select 1 from deliveries d
      join couriers c on c.id = d.assigned_courier_id
      where c.profile_id = auth.uid()
        and d.id::text = (storage.foldername(name))[1]
    )
  );

drop policy if exists "delivery_proofs_select" on storage.objects;
create policy "delivery_proofs_select" on storage.objects
  for select
  using (
    bucket_id = 'delivery-proofs'
    and exists (
      select 1 from deliveries d
      where d.id::text = (storage.foldername(name))[1]
        and (
          auth_role() = 'admin'
          or d.facility_id = auth_facility_id()
          or d.assigned_courier_id = auth_courier_id()
        )
    )
  );

-- No update/delete policy: proof objects are write-once from the app's
-- perspective. A "retake" before finalizing just authorizes a new path and
-- leaves the old, never-finalized object unreferenced (a documented
-- limitation — see docs/ROADMAP.md).

-- courier_create_proof_upload: authorizes a storage path before the client
-- uploads to it. SECURITY INVOKER — the caller only needs to SELECT their
-- own assigned delivery, which deliveries_select already permits.
create or replace function courier_create_proof_upload(
  p_delivery_id uuid,
  p_proof_type proof_file_type,
  p_mime_type text,
  p_file_size_bytes bigint
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
  v_extension text;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER', 'storagePath', null);
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'storagePath', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'storagePath', null);
  end if;

  if v_current_status <> 'en_route_to_dropoff' then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_DELIVERY_STATUS', 'storagePath', null);
  end if;

  if p_proof_type not in ('photo', 'signature') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_FILE_TYPE', 'storagePath', null);
  end if;

  if p_mime_type = 'image/jpeg' then
    v_extension := 'jpg';
  elsif p_mime_type = 'image/png' then
    v_extension := 'png';
  else
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_FILE_TYPE', 'storagePath', null);
  end if;

  if p_file_size_bytes is null or p_file_size_bytes <= 0 or p_file_size_bytes > 10485760 then
    return jsonb_build_object('success', false, 'errorCode', 'FILE_TOO_LARGE', 'storagePath', null);
  end if;

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'storagePath', p_delivery_id::text || '/' || p_proof_type::text || '/' || gen_random_uuid()::text || '.' || v_extension
  );
end;
$$;

revoke execute on function courier_create_proof_upload(uuid, proof_file_type, text, bigint) from public;
grant execute on function courier_create_proof_upload(uuid, proof_file_type, text, bigint) to authenticated;

-- courier_finalize_proof_upload: persists the proof_files row after the
-- client has uploaded to the authorized path. SECURITY INVOKER — relies on
-- the existing proof_files_insert RLS policy. Verifies the storage object
-- actually exists (a path the client never uploaded to is rejected, not
-- trusted).
--
-- Phase 6.1: accepts optional photo metadata (width/height/image_hash,
-- validated/bounded, never blindly trusted — true server-side derivation
-- would require a Storage-triggered Edge Function with an image library,
-- out of scope this phase) and, for signatures, required quality-validation
-- inputs (stroke count / path length / bounding box). orientation is never
-- accepted directly from the client; it's derived server-side from
-- width/height, the one piece of this metadata Postgres can compute itself.
create or replace function courier_finalize_proof_upload(
  p_delivery_id uuid,
  p_proof_type proof_file_type,
  p_storage_path text,
  p_mime_type text,
  p_file_size_bytes bigint,
  p_width integer default null,
  p_height integer default null,
  p_image_hash text default null,
  p_stroke_count integer default null,
  p_path_length double precision default null,
  p_bbox_width double precision default null,
  p_bbox_height double precision default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
  v_expected_prefix text;
  v_object_exists boolean;
  v_photo_count integer;
  v_orientation text;
  v_proof_id uuid;
  v_event_type text;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER', 'proof', null);
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'proof', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'proof', null);
  end if;

  if v_current_status <> 'en_route_to_dropoff' then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_DELIVERY_STATUS', 'proof', null);
  end if;

  v_expected_prefix := p_delivery_id::text || '/' || p_proof_type::text || '/';
  if left(p_storage_path, length(v_expected_prefix)) <> v_expected_prefix then
    return jsonb_build_object('success', false, 'errorCode', 'PROOF_PATH_MISMATCH', 'proof', null);
  end if;

  select exists (
    select 1 from storage.objects
    where bucket_id = 'delivery-proofs' and name = p_storage_path
  ) into v_object_exists;

  if not v_object_exists then
    return jsonb_build_object('success', false, 'errorCode', 'UPLOAD_NOT_FOUND', 'proof', null);
  end if;

  if p_mime_type not in ('image/jpeg', 'image/png') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_FILE_TYPE', 'proof', null);
  end if;

  if p_file_size_bytes is null or p_file_size_bytes <= 0 or p_file_size_bytes > 10485760 then
    return jsonb_build_object('success', false, 'errorCode', 'FILE_TOO_LARGE', 'proof', null);
  end if;

  if (p_width is not null and (p_width <= 0 or p_width > 10000))
    or (p_height is not null and (p_height <= 0 or p_height > 10000))
    or (p_image_hash is not null and p_image_hash !~ '^[a-f0-9]{64}$')
  then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_METADATA', 'proof', null);
  end if;

  v_orientation := case
    when p_width is null or p_height is null then null
    when p_width > p_height then 'landscape'
    when p_width < p_height then 'portrait'
    else 'square'
  end;

  if p_proof_type = 'photo' then
    select count(*) into v_photo_count from proof_files where delivery_id = p_delivery_id and file_type = 'photo';
    if v_photo_count >= 10 then
      return jsonb_build_object('success', false, 'errorCode', 'PHOTO_LIMIT_REACHED', 'proof', null);
    end if;
  end if;

  -- Signature quality: fail closed. A signature call missing any of these
  -- inputs, or falling under the minimum thresholds, is rejected — the
  -- client's own pre-check (see SignatureCaptureModal) is a UX convenience
  -- only, never trusted as the actual gate.
  if p_proof_type = 'signature' then
    if p_stroke_count is null or p_path_length is null or p_bbox_width is null or p_bbox_height is null then
      return jsonb_build_object('success', false, 'errorCode', 'SIGNATURE_TOO_SMALL', 'proof', null);
    end if;
    if p_stroke_count < 1
      or p_path_length < 60
      or sqrt(p_bbox_width ^ 2 + p_bbox_height ^ 2) < 40
    then
      return jsonb_build_object('success', false, 'errorCode', 'SIGNATURE_TOO_SMALL', 'proof', null);
    end if;

    delete from proof_files where delivery_id = p_delivery_id and file_type = 'signature';
  end if;

  insert into proof_files (
    delivery_id, uploaded_by, file_type, storage_path, mime_type, file_size_bytes, width, height, orientation, image_hash
  )
  values (
    p_delivery_id, auth.uid(), p_proof_type, p_storage_path, p_mime_type, p_file_size_bytes, p_width, p_height, v_orientation, p_image_hash
  )
  returning id into v_proof_id;

  v_event_type := case when p_proof_type = 'photo' then 'delivery_photo_uploaded' else 'recipient_signature_captured' end;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), v_event_type, v_current_status);

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'proof', (
      select jsonb_build_object(
        'id', p.id,
        'deliveryId', p.delivery_id,
        'proofType', p.file_type,
        'storagePath', p.storage_path,
        'mimeType', p.mime_type,
        'fileSizeBytes', p.file_size_bytes,
        'width', p.width,
        'height', p.height,
        'orientation', p.orientation,
        'imageHash', p.image_hash,
        'capturedAt', p.captured_at,
        'createdAt', p.created_at
      )
      from proof_files p
      where p.id = v_proof_id
    )
  );
end;
$$;

revoke execute on function courier_finalize_proof_upload(
  uuid, proof_file_type, text, text, bigint, integer, integer, text, integer, double precision, double precision, double precision
) from public;
grant execute on function courier_finalize_proof_upload(
  uuid, proof_file_type, text, text, bigint, integer, integer, text, integer, double precision, double precision, double precision
) to authenticated;

-- courier_remove_proof_photo: removes a photo the courier has already
-- finalized-uploaded, but only before the delivery is verified/marked
-- delivered — once that happens, proof becomes the permanent record and no
-- delete path exists for any role (see docs/SECURITY_GUIDE.md's retention
-- policy). Hard-deletes the proof_files row; the underlying Storage object
-- is left in place, consistent with the existing orphaned-retake limitation
-- already documented for this bucket. SECURITY DEFINER: couriers have no
-- direct DELETE grant on proof_files (no RLS policy permits it).
create or replace function courier_remove_proof_photo(
  p_delivery_id uuid,
  p_proof_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
  v_deleted_id uuid;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER');
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND');
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED');
  end if;

  if v_current_status <> 'en_route_to_dropoff' then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_DELIVERY_STATUS');
  end if;

  delete from proof_files
  where id = p_proof_id and delivery_id = p_delivery_id and file_type = 'photo'
  returning id into v_deleted_id;

  if v_deleted_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'PROOF_NOT_FOUND');
  end if;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), 'delivery_photo_removed', v_current_status);

  return jsonb_build_object('success', true, 'errorCode', null);
end;
$$;

revoke execute on function courier_remove_proof_photo(uuid, uuid) from public;
grant execute on function courier_remove_proof_photo(uuid, uuid) to authenticated;

-- courier_get_delivery_proof_status: read-only readiness summary. Returns
-- null (not a structured error) when the delivery doesn't exist or isn't
-- the caller's — same convention as courier_get_assigned_deliveries().
create or replace function courier_get_delivery_proof_status(p_delivery_id uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_status delivery_status;
  v_courier_confirmed boolean;
  v_recipient_name text;
  v_delivery_notes text;
  v_photo_count integer;
  v_has_signature boolean;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return null;
  end if;

  select status, courier_confirmed, recipient_name, delivery_notes
  into v_status, v_courier_confirmed, v_recipient_name, v_delivery_notes
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id;

  if not found then
    return null;
  end if;

  select count(*) filter (where file_type = 'photo'), bool_or(file_type = 'signature')
  into v_photo_count, v_has_signature
  from proof_files
  where delivery_id = p_delivery_id;

  return jsonb_build_object(
    'deliveryId', p_delivery_id,
    'photoCount', coalesce(v_photo_count, 0),
    'hasSignature', coalesce(v_has_signature, false),
    'courierConfirmed', v_courier_confirmed,
    'canMarkDelivered', coalesce(v_photo_count, 0) >= 1 and coalesce(v_has_signature, false) and v_status = 'en_route_to_dropoff',
    'recipientName', v_recipient_name,
    'deliveryNotes', v_delivery_notes
  );
end;
$$;

revoke execute on function courier_get_delivery_proof_status(uuid) from public;
grant execute on function courier_get_delivery_proof_status(uuid) to authenticated;

-- courier_verify_proof_and_mark_delivered: the only remaining way a
-- delivery reaches 'delivered'. SECURITY DEFINER — required for the same
-- reason as courier_update_delivery_status (couriers have no direct UPDATE
-- grant on deliveries).
--
-- Phase 6.1: in addition to the photo/signature count checks, re-validates
-- every proof_files row's underlying Storage object immediately before
-- marking delivered — object must exist, its recorded mime type and size
-- must match what Storage itself reports, and its path must belong to this
-- delivery. Fails closed (PROOF_INTEGRITY_FAILED) if anything doesn't
-- match, rather than trusting the proof_files row alone.
create or replace function courier_verify_proof_and_mark_delivered(
  p_delivery_id uuid,
  p_courier_confirmed boolean,
  p_recipient_name text default null,
  p_delivery_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
  v_photo_count integer;
  v_has_signature boolean;
  v_integrity_failures integer;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER', 'delivery', null);
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'delivery', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'delivery', null);
  end if;

  if v_current_status <> 'en_route_to_dropoff' then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_DELIVERY_STATUS', 'delivery', null);
  end if;

  select count(*) filter (where file_type = 'photo'), bool_or(file_type = 'signature')
  into v_photo_count, v_has_signature
  from proof_files
  where delivery_id = p_delivery_id;

  if coalesce(v_photo_count, 0) < 1 then
    return jsonb_build_object('success', false, 'errorCode', 'PHOTO_REQUIRED', 'delivery', null);
  end if;

  if not coalesce(v_has_signature, false) then
    return jsonb_build_object('success', false, 'errorCode', 'SIGNATURE_REQUIRED', 'delivery', null);
  end if;

  if not coalesce(p_courier_confirmed, false) then
    return jsonb_build_object('success', false, 'errorCode', 'COURIER_CONFIRMATION_REQUIRED', 'delivery', null);
  end if;

  select count(*) into v_integrity_failures
  from proof_files p
  left join storage.objects o
    on o.bucket_id = 'delivery-proofs' and o.name = p.storage_path
  where p.delivery_id = p_delivery_id
    and not p.archived
    and (
      o.name is null
      or (storage.foldername(o.name))[1] <> p_delivery_id::text
      or (p.mime_type is not null and o.metadata->>'mimetype' is not null and o.metadata->>'mimetype' <> p.mime_type)
      or (p.file_size_bytes is not null and o.metadata->>'size' is not null and (o.metadata->>'size')::bigint <> p.file_size_bytes)
    );

  if coalesce(v_integrity_failures, 0) > 0 then
    return jsonb_build_object('success', false, 'errorCode', 'PROOF_INTEGRITY_FAILED', 'delivery', null);
  end if;

  update deliveries
  set
    status = 'delivered',
    delivered_at = now(),
    courier_confirmed = true,
    recipient_name = p_recipient_name,
    delivery_notes = p_delivery_notes,
    proof_verified_at = now(),
    proof_verified_by = auth.uid()
  where id = p_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (p_delivery_id, auth.uid(), 'proof_of_delivery_verified', 'delivered', 'Proof of delivery verified by courier');

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), 'delivered', 'delivered');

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

revoke execute on function courier_verify_proof_and_mark_delivered(uuid, boolean, text, text) from public;
grant execute on function courier_verify_proof_and_mark_delivered(uuid, boolean, text, text) to authenticated;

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
