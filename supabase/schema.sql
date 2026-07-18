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

-- delivery_tracking_links (Phase 7): one row per issued customer tracking
-- link. Stores only a SHA-256 hash of the token, never the raw token — see
-- create_delivery_tracking_link() below for why.
create table delivery_tracking_links (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  revoked boolean not null default false,
  revoked_at timestamptz,
  revoked_by uuid references profiles (id) on delete set null,
  expires_at timestamptz not null,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  last_accessed_at timestamptz,
  access_count integer not null default 0
);

create index delivery_tracking_links_delivery_id_idx on delivery_tracking_links (delivery_id);
create index delivery_tracking_links_token_hash_idx on delivery_tracking_links (token_hash);

-- At most one active (non-revoked) link per delivery — regenerating always
-- revokes the previous one first.
create unique index delivery_tracking_links_one_active_per_delivery
  on delivery_tracking_links (delivery_id)
  where not revoked;

-- customer_tracking_access_attempts (Phase 7.1): privacy-conscious abuse-
-- protection log for the customer tracking endpoint. Never stores the raw
-- token (only its SHA-256 hash) or the raw IP (only an HMAC fingerprint
-- computed outside the database — see supabase/functions/customer-tracking).
-- RLS is enabled with ZERO policies below — no role has direct access;
-- every read/write goes through a SECURITY DEFINER function.
create table customer_tracking_access_attempts (
  id uuid primary key default gen_random_uuid(),
  requested_at timestamptz not null default now(),
  ip_fingerprint text not null,
  token_hash text,
  outcome text not null check (outcome in ('success', 'invalid_token', 'revoked', 'expired', 'rate_limited', 'locked')),
  user_agent_fingerprint text,
  response_time_ms integer
);

create index customer_tracking_access_attempts_ip_time_idx
  on customer_tracking_access_attempts (ip_fingerprint, requested_at);
create index customer_tracking_access_attempts_token_time_idx
  on customer_tracking_access_attempts (token_hash, requested_at);
create index customer_tracking_access_attempts_outcome_time_idx
  on customer_tracking_access_attempts (outcome, requested_at);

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
-- Courier profile consistency (0010): a couriers row must exist whenever a
-- profile's role is 'courier'. handle_new_user() above never creates one
-- (it only ever inserts into profiles), and no admin UI/RPC in this project
-- creates couriers rows either — see docs/PHASE_8_REGRESSION_REPORT.md for
-- the full root-cause analysis. This trigger closes that gap at the only
-- place that can't be bypassed, regardless of whether the role is set via
-- signup metadata, a future admin workflow, or direct SQL. Starts every
-- auto-created courier row `active = false, availability_status =
-- 'offline'` — a role change alone is never sufficient to make a courier
-- dispatchable; that stays a deliberate admin action
-- (admin_set_courier_availability, Phase 8). `on conflict (profile_id) do
-- nothing` (backed by couriers.profile_id's existing unique constraint)
-- guarantees this never creates a duplicate and never touches an existing
-- courier row's data.
create or replace function ensure_courier_row_for_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role = 'courier' and (tg_op = 'INSERT' or old.role is distinct from 'courier') then
    insert into couriers (profile_id, active, availability_status)
    values (new.id, false, 'offline')
    on conflict (profile_id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_ensure_courier_row on profiles;

create trigger profiles_ensure_courier_row
  after insert or update of role on profiles
  for each row
  execute function ensure_courier_row_for_role();

-- Backfill: any profiles.role = 'courier' row that predates this trigger
-- and has no matching couriers row yet. No-op on a fresh install (no
-- profiles exist at this point in the script); on an existing project,
-- backfilled rows start inactive/offline exactly like the trigger above.
insert into couriers (profile_id, active, availability_status)
select p.id, false, 'offline'
from profiles p
left join couriers c on c.profile_id = p.id
where p.role = 'courier'
  and c.id is null
on conflict (profile_id) do nothing;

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

-- delivery_tracking_links (Phase 7): admin sees all; facility sees their own
-- facility's deliveries' links. No policy grants any access to anon or to a
-- courier — the only anon-reachable path is customer_get_delivery_tracking()
-- below, a narrow SECURITY DEFINER function, never direct table access.
alter table delivery_tracking_links enable row level security;

create policy "delivery_tracking_links_select" on delivery_tracking_links
  for select using (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

create policy "delivery_tracking_links_insert" on delivery_tracking_links
  for insert with check (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

create policy "delivery_tracking_links_update" on delivery_tracking_links
  for update using (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

-- No delete policy — links are revoked, never removed, preserving the audit trail.

-- customer_tracking_access_attempts (Phase 7.1): RLS enabled, deliberately
-- ZERO policies of any kind — no role (anon, authenticated, admin,
-- facility, courier) has direct table access. Every access goes through a
-- SECURITY DEFINER function (log_customer_tracking_attempt,
-- customer_get_delivery_tracking_internal, admin_get_tracking_abuse_summary,
-- cleanup_customer_tracking_access_attempts — see below), which bypasses
-- RLS by running as the table owner.
alter table customer_tracking_access_attempts enable row level security;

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
-- Customer tracking (Phase 7)
-- ---------------------------------------------------------------------------
--
-- See docs/BUSINESS_RULES.md for the access-model rationale: this schema
-- has no customer identity/role, so Phase 7 implements secure tracking-link
-- access only (no authenticated customer accounts, no fake dashboard).

-- create_delivery_tracking_link: SECURITY INVOKER — relies on the
-- delivery_tracking_links_insert policy above. Fails with ACTIVE_LINK_EXISTS
-- rather than returning an existing link's info, because the raw token of
-- an existing link is not recoverable once issued — see
-- regenerate_delivery_tracking_link for the "I need a working link" path.
create or replace function create_delivery_tracking_link(p_delivery_id uuid)
returns jsonb
language plpgsql
-- pgcrypto's gen_random_bytes()/digest() live in the `extensions` schema on
-- many hosted Supabase projects, not `public` — search both so this works
-- regardless of which one this project actually uses.
set search_path = public, extensions
as $$
declare
  v_current_status delivery_status;
  v_token text;
  v_token_hash text;
  v_expires_at timestamptz;
begin
  select d.status
  into v_current_status
  from deliveries d
  where d.id = p_delivery_id
    and (auth_role() = 'admin' or d.facility_id = auth_facility_id());

  if not found then
    if exists (select 1 from deliveries where id = p_delivery_id) then
      return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'token', null, 'expiresAt', null);
    end if;
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'token', null, 'expiresAt', null);
  end if;

  if exists (select 1 from delivery_tracking_links where delivery_id = p_delivery_id and not revoked) then
    return jsonb_build_object('success', false, 'errorCode', 'ACTIVE_LINK_EXISTS', 'token', null, 'expiresAt', null);
  end if;

  v_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_token, 'sha256'), 'hex');
  v_expires_at := now() + interval '30 days';

  insert into delivery_tracking_links (delivery_id, token_hash, expires_at, created_by)
  values (p_delivery_id, v_token_hash, v_expires_at, auth.uid());

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), 'tracking_link_created', v_current_status);

  return jsonb_build_object('success', true, 'errorCode', null, 'token', v_token, 'expiresAt', v_expires_at);
end;
$$;

revoke execute on function create_delivery_tracking_link(uuid) from public;
grant execute on function create_delivery_tracking_link(uuid) to authenticated;

-- revoke_delivery_tracking_link: SECURITY INVOKER — relies on the
-- delivery_tracking_links_update policy above.
create or replace function revoke_delivery_tracking_link(p_delivery_id uuid)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_current_status delivery_status;
  v_revoked_id uuid;
begin
  select d.status into v_current_status
  from deliveries d
  where d.id = p_delivery_id
    and (auth_role() = 'admin' or d.facility_id = auth_facility_id());

  if not found then
    if exists (select 1 from deliveries where id = p_delivery_id) then
      return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED');
    end if;
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND');
  end if;

  update delivery_tracking_links
  set revoked = true, revoked_at = now(), revoked_by = auth.uid()
  where delivery_id = p_delivery_id and not revoked
  returning id into v_revoked_id;

  if v_revoked_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NO_ACTIVE_LINK');
  end if;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), 'tracking_link_revoked', v_current_status);

  return jsonb_build_object('success', true, 'errorCode', null);
end;
$$;

revoke execute on function revoke_delivery_tracking_link(uuid) from public;
grant execute on function revoke_delivery_tracking_link(uuid) to authenticated;

-- regenerate_delivery_tracking_link: atomically revokes any current active
-- link and issues a new one — one RPC call, one transaction.
create or replace function regenerate_delivery_tracking_link(p_delivery_id uuid)
returns jsonb
language plpgsql
-- See the comment on create_delivery_tracking_link above re: extensions.
set search_path = public, extensions
as $$
declare
  v_current_status delivery_status;
  v_token text;
  v_token_hash text;
  v_expires_at timestamptz;
begin
  select d.status into v_current_status
  from deliveries d
  where d.id = p_delivery_id
    and (auth_role() = 'admin' or d.facility_id = auth_facility_id());

  if not found then
    if exists (select 1 from deliveries where id = p_delivery_id) then
      return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'token', null, 'expiresAt', null);
    end if;
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'token', null, 'expiresAt', null);
  end if;

  update delivery_tracking_links
  set revoked = true, revoked_at = now(), revoked_by = auth.uid()
  where delivery_id = p_delivery_id and not revoked;

  v_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_token, 'sha256'), 'hex');
  v_expires_at := now() + interval '30 days';

  insert into delivery_tracking_links (delivery_id, token_hash, expires_at, created_by)
  values (p_delivery_id, v_token_hash, v_expires_at, auth.uid());

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status)
  values (p_delivery_id, auth.uid(), 'tracking_link_regenerated', v_current_status);

  return jsonb_build_object('success', true, 'errorCode', null, 'token', v_token, 'expiresAt', v_expires_at);
end;
$$;

revoke execute on function regenerate_delivery_tracking_link(uuid) from public;
grant execute on function regenerate_delivery_tracking_link(uuid) to authenticated;

-- customer_get_delivery_tracking: the sole anon-reachable RPC in the
-- project. SECURITY DEFINER — anon has (and must keep having) zero direct
-- table access; this function is the entire public surface, parameterized
-- only by an opaque high-entropy token, never a delivery ID, and returns a
-- curated projection, never a raw row. See docs/SECURITY_GUIDE.md for the
-- full list of fields deliberately excluded.
create or replace function customer_get_delivery_tracking(p_token text)
returns jsonb
language plpgsql
security definer
-- See the comment on create_delivery_tracking_link above re: extensions.
set search_path = public, extensions
as $$
declare
  v_token_hash text;
  v_link delivery_tracking_links%rowtype;
  v_delivery deliveries%rowtype;
  v_courier_first_name text;
  v_proof_available boolean;
  v_reference text;
  v_timeline jsonb;
begin
  if p_token is null or length(p_token) < 32 or length(p_token) > 128 then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TOKEN', 'tracking', null);
  end if;

  v_token_hash := encode(digest(p_token, 'sha256'), 'hex');

  select * into v_link from delivery_tracking_links where token_hash = v_token_hash;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TOKEN', 'tracking', null);
  end if;

  if v_link.revoked then
    return jsonb_build_object('success', false, 'errorCode', 'REVOKED', 'tracking', null);
  end if;

  if v_link.expires_at < now() then
    return jsonb_build_object('success', false, 'errorCode', 'EXPIRED', 'tracking', null);
  end if;

  update delivery_tracking_links
  set last_accessed_at = now(), access_count = access_count + 1
  where id = v_link.id;

  select * into v_delivery from deliveries where id = v_link.delivery_id;

  select p.full_name into v_courier_first_name
  from couriers c
  join profiles p on p.id = c.profile_id
  where c.id = v_delivery.assigned_courier_id;

  if v_courier_first_name is not null then
    v_courier_first_name := split_part(v_courier_first_name, ' ', 1);
  end if;

  select exists (select 1 from proof_files where delivery_id = v_delivery.id) into v_proof_available;

  v_reference := upper(left(v_link.id::text, 8));

  select coalesce(jsonb_agg(
    jsonb_build_object('type', e.event_type, 'occurredAt', e.created_at)
    order by e.created_at asc
  ), '[]'::jsonb)
  into v_timeline
  from delivery_events e
  where e.delivery_id = v_delivery.id
    and e.event_type in (
      'delivery_requested', 'assigned', 'courier_assigned', 'en_route_to_pickup',
      'picked_up', 'en_route_to_dropoff', 'delivered', 'exception_reported', 'cancelled'
    );

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'tracking', jsonb_build_object(
      'deliveryReference', v_reference,
      'status', v_delivery.status,
      'pickupSummary', v_delivery.pickup_city || ', ' || v_delivery.pickup_state,
      'dropoffSummary', v_delivery.dropoff_city || ', ' || v_delivery.dropoff_state,
      'scheduledAt', v_delivery.requested_pickup_at,
      'estimatedArrivalAt', null,
      'deliveredAt', v_delivery.delivered_at,
      'courierDisplayName', v_courier_first_name,
      'timeline', v_timeline,
      'proofAvailable', v_proof_available,
      'recipientConfirmationName', case when v_delivery.status = 'delivered' then v_delivery.recipient_name else null end
    )
  );
end;
$$;

-- Phase 7.1: this function is superseded by
-- customer_get_delivery_tracking_internal() below, reachable only through
-- the customer-tracking Edge Function (service_role). Left installed for
-- reference, granted to nobody.
revoke execute on function customer_get_delivery_tracking(text) from public;

-- ---------------------------------------------------------------------------
-- Rate-limit configuration (Phase 7.1) — centralized, documented, single source
-- ---------------------------------------------------------------------------
--
-- These are initial operational defaults, not tuned against real traffic.
-- Revisit after observing real usage patterns. A normal visitor polling one
-- delivery every 20 seconds (Phase 7's default) makes ~15 requests per 5
-- minutes — comfortably under every limit below.

create or replace function customer_tracking_rate_limit_config()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    -- Per-IP request volume.
    'ipWindow5MinLimit', 20,
    'ipWindow1HourLimit', 100,
    -- Per-IP failed (invalid/revoked/expired) attempts — escalating cooldown.
    -- Reaching the Nth failed attempt within 10 minutes (N = 5, 6, 7)
    -- imposes a 2s / 4s / 8s cooldown before the gate will even attempt a
    -- lookup for that IP again. Reaching 7 failed attempts within the same
    -- 10-minute window, OR 10 within a 30-minute window, triggers a full
    -- temporary lockout instead of a cooldown.
    'ipFailedCooldownWindowMinutes', 10,
    'ipFailedCooldownStartAt', 4,
    'ipFailedLockoutWithinWindowAt', 7,
    'ipFailedLockoutWindowMinutes', 30,
    'ipFailedLockoutWindowAt', 10,
    -- Lockout duration escalates with repeat offenses (counted by prior
    -- 'locked' outcomes for this IP fingerprint in the last 24 hours).
    'lockoutTier1Seconds', 300,
    'lockoutTier2Seconds', 900,
    'lockoutTier3Seconds', 3600,
    -- Generic volume-limit retry hint (not an escalating cooldown, just a
    -- flat "slow down" window).
    'volumeLimitRetrySeconds', 60,
    -- Per-token request volume — bounds how hard a leaked valid token can
    -- be polled, independent of which IP(s) are doing the polling.
    'tokenWindow5MinLimit', 30
  );
$$;

-- ---------------------------------------------------------------------------
-- log_customer_tracking_attempt (Phase 7.1) — the only insert path for the log table
-- ---------------------------------------------------------------------------

create or replace function log_customer_tracking_attempt(
  p_ip_fingerprint text,
  p_token_hash text,
  p_outcome text,
  p_user_agent_fingerprint text,
  p_response_time_ms integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into customer_tracking_access_attempts (
    ip_fingerprint, token_hash, outcome, user_agent_fingerprint, response_time_ms
  ) values (
    p_ip_fingerprint, p_token_hash, p_outcome, p_user_agent_fingerprint, p_response_time_ms
  );
end;
$$;

revoke execute on function log_customer_tracking_attempt(text, text, text, text, integer) from public;
revoke execute on function log_customer_tracking_attempt(text, text, text, text, integer) from anon;
revoke execute on function log_customer_tracking_attempt(text, text, text, text, integer) from authenticated;
grant execute on function log_customer_tracking_attempt(text, text, text, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- customer_get_delivery_tracking_internal (Phase 7.1) — rate-limited lookup gateway
-- ---------------------------------------------------------------------------
--
-- SECURITY DEFINER, callable only by service_role (see grants below) — i.e.
-- only from inside the customer-tracking Edge Function, never directly from
-- a browser/app. Accepts the RAW token (the Edge Function has already
-- validated its format) plus a pre-computed IP fingerprint and optional
-- user-agent fingerprint — never a raw IP address.
--
-- Concurrency: pg_advisory_xact_lock serializes concurrent requests sharing
-- the same ip_fingerprint for the duration of this transaction, so two
-- simultaneous requests from the same fingerprint cannot both read "9
-- attempts" and both proceed past a limit of 10 — the second waits for the
-- first's transaction (and its logged attempt) to commit before it reads
-- the count itself.
create or replace function customer_get_delivery_tracking_internal(
  p_token text,
  p_ip_fingerprint text,
  p_user_agent_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
-- pgcrypto's digest() lives in the `extensions` schema on many hosted
-- Supabase projects, not `public` — search both so this works regardless
-- of which one this project actually uses.
set search_path = public, extensions
as $$
declare
  v_config jsonb := customer_tracking_rate_limit_config();
  v_start_time timestamptz := clock_timestamp();
  v_token_hash text;
  v_ip_5min_count integer;
  v_ip_1hour_count integer;
  v_ip_failed_recent_count integer;
  v_ip_failed_lockout_window_count integer;
  v_recent_lock_count integer;
  v_token_5min_count integer;
  v_retry_after integer;
  v_link delivery_tracking_links%rowtype;
  v_delivery deliveries%rowtype;
  v_courier_first_name text;
  v_proof_available boolean;
  v_reference text;
  v_timeline jsonb;
begin
  if p_ip_fingerprint is null or length(p_ip_fingerprint) = 0 then
    -- Should be unreachable — the Edge Function always computes one — but
    -- fail closed rather than proceed with an ungoverned request.
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TOKEN', 'tracking', null, 'retryAfterSeconds', null);
  end if;

  -- Serialize concurrent requests for this IP fingerprint for the rest of
  -- this transaction.
  perform pg_advisory_xact_lock(hashtextextended(p_ip_fingerprint, 0));

  if p_token is null or length(p_token) < 32 or length(p_token) > 128 then
    perform log_customer_tracking_attempt(p_ip_fingerprint, null, 'invalid_token', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TOKEN', 'tracking', null, 'retryAfterSeconds', null);
  end if;

  v_token_hash := encode(digest(p_token, 'sha256'), 'hex');

  -- ---- Rate-limit gate (checked before any lookup happens) ----

  select count(*) into v_ip_failed_lockout_window_count
  from customer_tracking_access_attempts
  where ip_fingerprint = p_ip_fingerprint
    and requested_at > now() - make_interval(mins => (v_config->>'ipFailedLockoutWindowMinutes')::int)
    and outcome in ('invalid_token', 'revoked', 'expired');

  select count(*) into v_ip_failed_recent_count
  from customer_tracking_access_attempts
  where ip_fingerprint = p_ip_fingerprint
    and requested_at > now() - make_interval(mins => (v_config->>'ipFailedCooldownWindowMinutes')::int)
    and outcome in ('invalid_token', 'revoked', 'expired');

  if v_ip_failed_lockout_window_count >= (v_config->>'ipFailedLockoutWindowAt')::int
    or v_ip_failed_recent_count >= (v_config->>'ipFailedLockoutWithinWindowAt')::int
  then
    select count(*) into v_recent_lock_count
    from customer_tracking_access_attempts
    where ip_fingerprint = p_ip_fingerprint
      and requested_at > now() - interval '24 hours'
      and outcome = 'locked';

    v_retry_after := case
      when v_recent_lock_count >= 2 then (v_config->>'lockoutTier3Seconds')::int
      when v_recent_lock_count = 1 then (v_config->>'lockoutTier2Seconds')::int
      else (v_config->>'lockoutTier1Seconds')::int
    end;

    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'locked', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'LOCKED', 'tracking', null, 'retryAfterSeconds', v_retry_after);
  end if;

  if v_ip_failed_recent_count >= (v_config->>'ipFailedCooldownStartAt')::int then
    -- 4 prior failures -> this is the 5th -> 2s; 5 prior -> 6th -> 4s; 6 prior -> 7th -> 8s.
    v_retry_after := power(
      2,
      least(v_ip_failed_recent_count - (v_config->>'ipFailedCooldownStartAt')::int + 1, 3)
    )::int;
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'rate_limited', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'RATE_LIMITED', 'tracking', null, 'retryAfterSeconds', v_retry_after);
  end if;

  select count(*) into v_ip_5min_count
  from customer_tracking_access_attempts
  where ip_fingerprint = p_ip_fingerprint and requested_at > now() - interval '5 minutes';

  select count(*) into v_ip_1hour_count
  from customer_tracking_access_attempts
  where ip_fingerprint = p_ip_fingerprint and requested_at > now() - interval '1 hour';

  if v_ip_5min_count >= (v_config->>'ipWindow5MinLimit')::int or v_ip_1hour_count >= (v_config->>'ipWindow1HourLimit')::int then
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'rate_limited', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object(
      'success', false, 'errorCode', 'RATE_LIMITED', 'tracking', null,
      'retryAfterSeconds', (v_config->>'volumeLimitRetrySeconds')::int
    );
  end if;

  select count(*) into v_token_5min_count
  from customer_tracking_access_attempts
  where token_hash = v_token_hash and requested_at > now() - interval '5 minutes';

  if v_token_5min_count >= (v_config->>'tokenWindow5MinLimit')::int then
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'rate_limited', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object(
      'success', false, 'errorCode', 'RATE_LIMITED', 'tracking', null,
      'retryAfterSeconds', (v_config->>'volumeLimitRetrySeconds')::int
    );
  end if;

  -- ---- Gate passed: perform the actual lookup (same logic as the
  -- superseded customer_get_delivery_tracking, moved here) ----

  select * into v_link from delivery_tracking_links where token_hash = v_token_hash;

  if not found then
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'invalid_token', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_TOKEN', 'tracking', null, 'retryAfterSeconds', null);
  end if;

  if v_link.revoked then
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'revoked', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'REVOKED', 'tracking', null, 'retryAfterSeconds', null);
  end if;

  if v_link.expires_at < now() then
    perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'expired', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);
    return jsonb_build_object('success', false, 'errorCode', 'EXPIRED', 'tracking', null, 'retryAfterSeconds', null);
  end if;

  update delivery_tracking_links
  set last_accessed_at = now(), access_count = access_count + 1
  where id = v_link.id;

  select * into v_delivery from deliveries where id = v_link.delivery_id;

  select p.full_name into v_courier_first_name
  from couriers c
  join profiles p on p.id = c.profile_id
  where c.id = v_delivery.assigned_courier_id;

  if v_courier_first_name is not null then
    v_courier_first_name := split_part(v_courier_first_name, ' ', 1);
  end if;

  select exists (select 1 from proof_files where delivery_id = v_delivery.id) into v_proof_available;

  v_reference := upper(left(v_link.id::text, 8));

  select coalesce(jsonb_agg(
    jsonb_build_object('type', e.event_type, 'occurredAt', e.created_at)
    order by e.created_at asc
  ), '[]'::jsonb)
  into v_timeline
  from delivery_events e
  where e.delivery_id = v_delivery.id
    and e.event_type in (
      'delivery_requested', 'assigned', 'courier_assigned', 'en_route_to_pickup',
      'picked_up', 'en_route_to_dropoff', 'delivered', 'exception_reported', 'cancelled'
    );

  perform log_customer_tracking_attempt(p_ip_fingerprint, v_token_hash, 'success', p_user_agent_fingerprint, round(extract(epoch from clock_timestamp() - v_start_time) * 1000)::integer);

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'retryAfterSeconds', null,
    'tracking', jsonb_build_object(
      'deliveryReference', v_reference,
      'status', v_delivery.status,
      'pickupSummary', v_delivery.pickup_city || ', ' || v_delivery.pickup_state,
      'dropoffSummary', v_delivery.dropoff_city || ', ' || v_delivery.dropoff_state,
      'scheduledAt', v_delivery.requested_pickup_at,
      'estimatedArrivalAt', null,
      'deliveredAt', v_delivery.delivered_at,
      'courierDisplayName', v_courier_first_name,
      'timeline', v_timeline,
      'proofAvailable', v_proof_available,
      'recipientConfirmationName', case when v_delivery.status = 'delivered' then v_delivery.recipient_name else null end
    )
  );
end;
$$;

revoke execute on function customer_get_delivery_tracking_internal(text, text, text) from public;
revoke execute on function customer_get_delivery_tracking_internal(text, text, text) from anon;
revoke execute on function customer_get_delivery_tracking_internal(text, text, text) from authenticated;
grant execute on function customer_get_delivery_tracking_internal(text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- admin_get_tracking_abuse_summary — aggregate-only operational visibility
-- ---------------------------------------------------------------------------
--
-- SECURITY DEFINER (required — customer_tracking_access_attempts has no RLS
-- policies at all, so even admin needs a bypassing function to read it).
-- Returns counts only, never raw rows, never IP fingerprints, never tokens.

create or replace function admin_get_tracking_abuse_summary(p_since timestamptz default now() - interval '24 hours')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_summary jsonb;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'summary', null);
  end if;

  select jsonb_build_object(
    'since', p_since,
    'until', now(),
    'totalRequests', count(*),
    'success', count(*) filter (where outcome = 'success'),
    'invalidToken', count(*) filter (where outcome = 'invalid_token'),
    'revoked', count(*) filter (where outcome = 'revoked'),
    'expired', count(*) filter (where outcome = 'expired'),
    'rateLimited', count(*) filter (where outcome = 'rate_limited'),
    'locked', count(*) filter (where outcome = 'locked'),
    'uniqueIpFingerprints', count(distinct ip_fingerprint)
  )
  into v_summary
  from customer_tracking_access_attempts
  where requested_at >= p_since;

  return jsonb_build_object('success', true, 'errorCode', null, 'summary', v_summary);
end;
$$;

revoke execute on function admin_get_tracking_abuse_summary(timestamptz) from public;
grant execute on function admin_get_tracking_abuse_summary(timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- Retention (Phase 7.1) — NOT scheduled by this migration
-- ---------------------------------------------------------------------------
--
-- pg_cron availability cannot be assumed on every Supabase project/tier —
-- see docs/ARCHITECTURE.md for how to schedule this if your project has it
-- enabled, or run it manually/via an external scheduler otherwise.

create or replace function cleanup_customer_tracking_access_attempts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted_success integer;
  v_deleted_other integer;
begin
  delete from customer_tracking_access_attempts
  where outcome = 'success' and requested_at < now() - interval '30 days';
  get diagnostics v_deleted_success = row_count;

  delete from customer_tracking_access_attempts
  where outcome <> 'success' and requested_at < now() - interval '90 days';
  get diagnostics v_deleted_other = row_count;

  return jsonb_build_object('deletedSuccess', v_deleted_success, 'deletedOther', v_deleted_other, 'ranAt', now());
end;
$$;

revoke execute on function cleanup_customer_tracking_access_attempts() from public;
revoke execute on function cleanup_customer_tracking_access_attempts() from anon;
revoke execute on function cleanup_customer_tracking_access_attempts() from authenticated;
grant execute on function cleanup_customer_tracking_access_attempts() to service_role;

-- Example (NOT executed by this migration) of scheduling the above if
-- pg_cron is enabled on your project — run manually in the SQL Editor only
-- after confirming `select * from pg_extension where extname = 'pg_cron';`
-- returns a row:
--
-- select cron.schedule(
--   'cleanup-customer-tracking-access-attempts',
--   '0 3 * * *',
--   $$select cleanup_customer_tracking_access_attempts();$$
-- );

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

-- =============================================================================
-- Phase 8: Operations & Administration
-- =============================================================================
--
-- Exceptions (structured type/photo/GPS placeholder), delivery cancellation,
-- delivery reassignment, courier availability, a general-purpose admin audit
-- log, SLA rules/monitoring, and a KPI reporting RPC. See
-- supabase/migrations/0008_operations_administration.sql for the standalone,
-- idempotent version of this section (identical content) — that file is
-- what to run against an existing project; this section is what a fresh
-- install picks up automatically. Does not modify any Phase 1-7.1 table,
-- policy, or function except admin_assign_courier_to_delivery, which is
-- extended (old 2-arg signature dropped, replaced by a 3-arg version with
-- an optional reason) rather than redesigned.

-- ---------------------------------------------------------------------------
-- 1. Enums
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type where typname = 'exception_type') then
    create type exception_type as enum (
      'recipient_unavailable', 'incorrect_address', 'facility_closed', 'access_denied',
      'vehicle_issue', 'package_damaged', 'weather_delay', 'traffic_delay',
      'customer_refusal', 'other'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'courier_availability_status') then
    create type courier_availability_status as enum ('available', 'busy', 'offline', 'break');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Table extensions
-- ---------------------------------------------------------------------------

alter table exceptions
  add column if not exists exception_type exception_type not null default 'other',
  add column if not exists photo_storage_path text,
  add column if not exists delivery_status_at_time delivery_status,
  add column if not exists latitude double precision,
  add column if not exists longitude double precision;

alter table deliveries
  add column if not exists cancellation_reason text,
  add column if not exists cancelled_by uuid references profiles (id) on delete set null,
  add column if not exists cancelled_at timestamptz;

alter table couriers
  add column if not exists availability_status courier_availability_status not null default 'offline';

create index if not exists couriers_availability_status_idx on couriers (availability_status);

-- ---------------------------------------------------------------------------
-- 3. audit_log
-- ---------------------------------------------------------------------------
--
-- General-purpose administrative audit trail — distinct from
-- delivery_events, which remains the delivery-specific chain-of-custody
-- log every role can see for deliveries they're party to. audit_log is
-- broader (logins, availability changes, cancellations, tracking-link
-- management) and admin-only. Recording starts from Phase 8 onward — not
-- retroactively populated for Phase 1-7.1 actions.

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  actor_profile_id uuid references profiles (id) on delete set null,
  actor_role profile_role,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  old_value jsonb,
  new_value jsonb
);

create index if not exists audit_log_occurred_at_idx on audit_log (occurred_at desc);
create index if not exists audit_log_entity_idx on audit_log (entity_type, entity_id);
create index if not exists audit_log_actor_idx on audit_log (actor_profile_id);

alter table audit_log enable row level security;

drop policy if exists "audit_log_select" on audit_log;
create policy "audit_log_select" on audit_log
  for select using (auth_role() = 'admin');

-- No insert/update/delete policy — every write goes through
-- write_audit_log() (SECURITY DEFINER, below). Read-only for admin.

-- ---------------------------------------------------------------------------
-- 4. sla_rules
-- ---------------------------------------------------------------------------

create table if not exists sla_rules (
  id uuid primary key default gen_random_uuid(),
  urgency delivery_urgency not null unique,
  assignment_minutes integer not null,
  pickup_minutes integer not null,
  transit_minutes integer not null,
  delivery_minutes integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger sla_rules_set_updated_at
  before update on sla_rules
  for each row execute function set_updated_at();

insert into sla_rules (urgency, assignment_minutes, pickup_minutes, transit_minutes, delivery_minutes)
values
  ('standard', 60, 120, 180, 360),
  ('priority', 30, 60, 90, 180),
  ('stat', 10, 20, 30, 60)
on conflict (urgency) do nothing;

alter table sla_rules enable row level security;

drop policy if exists "sla_rules_select" on sla_rules;
create policy "sla_rules_select" on sla_rules
  for select using (auth_role() = 'admin');

-- No insert/update/delete policy this phase — thresholds are seeded above
-- and editable only via direct SQL Editor access for now.

-- ---------------------------------------------------------------------------
-- 5. Storage: delivery-exception-photos (private, separate from delivery-proofs)
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('delivery-exception-photos', 'delivery-exception-photos', false)
on conflict (id) do nothing;

drop policy if exists "delivery_exception_photos_courier_insert" on storage.objects;
create policy "delivery_exception_photos_courier_insert" on storage.objects
  for insert
  with check (
    bucket_id = 'delivery-exception-photos'
    and exists (
      select 1 from deliveries d
      join couriers c on c.id = d.assigned_courier_id
      where c.profile_id = auth.uid()
        and d.id::text = (storage.foldername(name))[1]
    )
  );

drop policy if exists "delivery_exception_photos_select" on storage.objects;
create policy "delivery_exception_photos_select" on storage.objects
  for select
  using (
    bucket_id = 'delivery-exception-photos'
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

-- ---------------------------------------------------------------------------
-- 6. write_audit_log — the only insert path into audit_log
-- ---------------------------------------------------------------------------

create or replace function write_audit_log(
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_old_value jsonb default null,
  p_new_value jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_role profile_role;
begin
  select role into v_actor_role from profiles where id = auth.uid();

  insert into audit_log (actor_profile_id, actor_role, action, entity_type, entity_id, old_value, new_value)
  values (auth.uid(), v_actor_role, p_action, p_entity_type, p_entity_id, p_old_value, p_new_value);
end;
$$;

revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from public;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from anon;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from authenticated;

-- ---------------------------------------------------------------------------
-- 7. recompute_courier_availability — internal helper
-- ---------------------------------------------------------------------------
--
-- "Busy" is a computed consequence of having an active delivery, not a
-- value a courier or admin sets directly. Never clobbers 'offline' — only
-- toggles between 'busy' and 'available'.
create or replace function recompute_courier_availability(p_courier_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active_count integer;
  v_current courier_availability_status;
begin
  if p_courier_id is null then
    return;
  end if;

  select count(*) into v_active_count
  from deliveries
  where assigned_courier_id = p_courier_id
    and status in ('assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_dropoff', 'exception');

  select availability_status into v_current from couriers where id = p_courier_id;
  if v_current is null then
    return;
  end if;

  if v_active_count > 0 then
    if v_current <> 'busy' and v_current <> 'offline' then
      update couriers set availability_status = 'busy' where id = p_courier_id;
    elsif v_current = 'offline' then
      update couriers set availability_status = 'busy' where id = p_courier_id;
    end if;
  else
    if v_current = 'busy' then
      update couriers set availability_status = 'available' where id = p_courier_id;
    end if;
  end if;
end;
$$;

revoke execute on function recompute_courier_availability(uuid) from public;
revoke execute on function recompute_courier_availability(uuid) from anon;
revoke execute on function recompute_courier_availability(uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 8. courier_create_exception_photo_upload
-- ---------------------------------------------------------------------------
--
-- Mirrors courier_create_proof_upload (Phase 6) but is valid at ANY active
-- delivery stage, not only en_route_to_dropoff.
create or replace function courier_create_exception_photo_upload(
  p_delivery_id uuid,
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
    'storagePath', p_delivery_id::text || '/' || gen_random_uuid()::text || '.' || v_extension
  );
end;
$$;

revoke execute on function courier_create_exception_photo_upload(uuid, text, bigint) from public;
grant execute on function courier_create_exception_photo_upload(uuid, text, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. courier_report_exception
-- ---------------------------------------------------------------------------
create or replace function courier_report_exception(
  p_delivery_id uuid,
  p_exception_type exception_type,
  p_notes text,
  p_photo_storage_path text default null,
  p_photo_mime_type text default null,
  p_photo_file_size_bytes bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_courier_id uuid;
  v_current_status delivery_status;
  v_expected_prefix text;
  v_object_exists boolean;
  v_exception_id uuid;
begin
  select id into v_courier_id from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER', 'exceptionId', null);
  end if;

  select status into v_current_status
  from deliveries
  where id = p_delivery_id and assigned_courier_id = v_courier_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'exceptionId', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'exceptionId', null);
  end if;

  if v_current_status = 'exception' then
    return jsonb_build_object('success', false, 'errorCode', 'ALREADY_EXCEPTION', 'exceptionId', null);
  end if;

  if p_notes is null or length(trim(p_notes)) = 0 then
    return jsonb_build_object('success', false, 'errorCode', 'NOTES_REQUIRED', 'exceptionId', null);
  end if;

  if p_exception_type = 'other' and length(trim(p_notes)) < 10 then
    return jsonb_build_object('success', false, 'errorCode', 'NOTES_TOO_SHORT', 'exceptionId', null);
  end if;

  if p_photo_storage_path is not null then
    v_expected_prefix := p_delivery_id::text || '/';
    if left(p_photo_storage_path, length(v_expected_prefix)) <> v_expected_prefix then
      return jsonb_build_object('success', false, 'errorCode', 'PROOF_PATH_MISMATCH', 'exceptionId', null);
    end if;

    select exists (
      select 1 from storage.objects
      where bucket_id = 'delivery-exception-photos' and name = p_photo_storage_path
    ) into v_object_exists;

    if not v_object_exists then
      return jsonb_build_object('success', false, 'errorCode', 'UPLOAD_NOT_FOUND', 'exceptionId', null);
    end if;
  end if;

  insert into exceptions (
    delivery_id, reported_by, type, description, exception_type, photo_storage_path, delivery_status_at_time
  )
  values (
    p_delivery_id, auth.uid(), p_exception_type::text, p_notes, p_exception_type, p_photo_storage_path, v_current_status
  )
  returning id into v_exception_id;

  update deliveries set status = 'exception' where id = p_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (p_delivery_id, auth.uid(), 'exception_reported', 'exception', p_notes);

  perform write_audit_log(
    'exception_reported', 'delivery', p_delivery_id,
    jsonb_build_object('status', v_current_status),
    jsonb_build_object('status', 'exception', 'exceptionType', p_exception_type, 'exceptionId', v_exception_id)
  );

  perform recompute_courier_availability(v_courier_id);

  return jsonb_build_object('success', true, 'errorCode', null, 'exceptionId', v_exception_id);
end;
$$;

revoke execute on function courier_report_exception(uuid, exception_type, text, text, text, bigint) from public;
grant execute on function courier_report_exception(uuid, exception_type, text, text, text, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. admin_resolve_exception
-- ---------------------------------------------------------------------------
create or replace function admin_resolve_exception(
  p_exception_id uuid,
  p_resume_status delivery_status
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delivery_id uuid;
  v_current_status delivery_status;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED');
  end if;

  if p_resume_status not in ('assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_dropoff') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_RESUME_STATUS');
  end if;

  select delivery_id into v_delivery_id from exceptions where id = p_exception_id;
  if v_delivery_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'EXCEPTION_NOT_FOUND');
  end if;

  select status into v_current_status from deliveries where id = v_delivery_id for update;

  if v_current_status <> 'exception' then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_IN_EXCEPTION');
  end if;

  update exceptions set resolved = true, resolved_at = now() where id = p_exception_id;
  update deliveries set status = p_resume_status where id = v_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (v_delivery_id, auth.uid(), 'exception_resolved', p_resume_status, 'Exception resolved by admin');

  perform write_audit_log(
    'exception_resolved', 'delivery', v_delivery_id,
    jsonb_build_object('status', 'exception'),
    jsonb_build_object('status', p_resume_status, 'exceptionId', p_exception_id)
  );

  perform recompute_courier_availability(
    (select assigned_courier_id from deliveries where id = v_delivery_id)
  );

  return jsonb_build_object('success', true, 'errorCode', null);
end;
$$;

revoke execute on function admin_resolve_exception(uuid, delivery_status) from public;
grant execute on function admin_resolve_exception(uuid, delivery_status) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. admin_cancel_delivery
-- ---------------------------------------------------------------------------

create or replace function admin_cancel_delivery(
  p_delivery_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current_status delivery_status;
  v_courier_id uuid;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'delivery', null);
  end if;

  if p_reason is null or length(trim(p_reason)) = 0 then
    return jsonb_build_object('success', false, 'errorCode', 'REASON_REQUIRED', 'delivery', null);
  end if;

  select status, assigned_courier_id into v_current_status, v_courier_id
  from deliveries where id = p_delivery_id for update;

  if not found then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_NOT_FOUND', 'delivery', null);
  end if;

  if v_current_status in ('delivered', 'cancelled') then
    return jsonb_build_object('success', false, 'errorCode', 'DELIVERY_LOCKED', 'delivery', null);
  end if;

  update deliveries
  set status = 'cancelled', cancellation_reason = p_reason, cancelled_by = auth.uid(), cancelled_at = now()
  where id = p_delivery_id;

  insert into delivery_events (delivery_id, actor_profile_id, event_type, status, notes)
  values (p_delivery_id, auth.uid(), 'cancelled', 'cancelled', p_reason);

  perform write_audit_log(
    'delivery_cancelled', 'delivery', p_delivery_id,
    jsonb_build_object('status', v_current_status),
    jsonb_build_object('status', 'cancelled', 'reason', p_reason)
  );

  perform recompute_courier_availability(v_courier_id);

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'delivery', (select to_jsonb(d) from deliveries d where d.id = p_delivery_id)
  );
end;
$$;

revoke execute on function admin_cancel_delivery(uuid, text) from public;
grant execute on function admin_cancel_delivery(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 12. admin_assign_courier_to_delivery — extended with reason + availability
-- ---------------------------------------------------------------------------
--
-- The Phase 5 (0003) 2-argument version is explicitly dropped before this
-- 3-argument replacement is created — otherwise Postgres would keep both
-- as separate overloads, leaving the old, un-audited, availability-blind
-- version reachable.
drop function if exists admin_assign_courier_to_delivery(uuid, uuid);

-- Phase 8 regression fix (0009): SECURITY DEFINER, not INVOKER. The nested
-- write_audit_log()/recompute_courier_availability() calls below are
-- themselves SECURITY DEFINER with EXECUTE revoked from authenticated (see
-- those functions above) — under INVOKER they ran as the calling
-- `authenticated` role and failed with "permission denied" on every call.
-- Under DEFINER they run as the function owner and succeed, without
-- granting either helper directly to authenticated. Since DEFINER bypasses
-- the deliveries_update/delivery_events_insert RLS admin branches that
-- previously backstopped this function, the auth check below was tightened
-- from `<>` to `is distinct from` (NULL-safe) — see
-- docs/PHASE_8_REGRESSION_REPORT.md for the full analysis.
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
-- 13. Courier availability RPCs
-- ---------------------------------------------------------------------------
-- Phase 8 regression fix (0009): SECURITY DEFINER, not INVOKER — same root
-- cause and fix as admin_assign_courier_to_delivery above. No auth hardening
-- needed here: the target courier row is derived solely from
-- `couriers.profile_id = auth.uid()`, with no courier-id parameter a caller
-- could substitute another courier's id into, so this function could only
-- ever act on the caller's own row, with or without RLS in the path.
-- Inactive-courier availability gate (0011): a courier whose account is not
-- administratively active (couriers.active = false) cannot self-select
-- 'available' — only administratively active couriers may. 'break' remains
-- unrestricted since it doesn't make a courier dispatchable. See
-- docs/BUSINESS_RULES.md and docs/PHASE_8_REGRESSION_REPORT.md.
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
  select id, active into v_courier_id, v_active from couriers where profile_id = auth.uid();
  if v_courier_id is null then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_A_COURIER');
  end if;

  if p_status not in ('available', 'break') then
    return jsonb_build_object('success', false, 'errorCode', 'INVALID_STATUS');
  end if;

  if p_status = 'available' then
    -- NULL-safe: catches both `false` and an unexpected NULL, without
    -- relying on couriers.active's `not null` constraint holding.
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

create or replace function admin_set_courier_availability(p_courier_id uuid, p_status courier_availability_status)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_status courier_availability_status;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED');
  end if;

  select availability_status into v_old_status from couriers where id = p_courier_id;
  if v_old_status is null then
    return jsonb_build_object('success', false, 'errorCode', 'COURIER_NOT_FOUND');
  end if;

  update couriers set availability_status = p_status where id = p_courier_id;

  perform write_audit_log(
    'courier_availability_changed', 'courier', p_courier_id,
    jsonb_build_object('status', v_old_status), jsonb_build_object('status', p_status)
  );

  return jsonb_build_object('success', true, 'errorCode', null, 'status', p_status);
end;
$$;

revoke execute on function admin_set_courier_availability(uuid, courier_availability_status) from public;
grant execute on function admin_set_courier_availability(uuid, courier_availability_status) to authenticated;

-- ---------------------------------------------------------------------------
-- 14. log_user_login
-- ---------------------------------------------------------------------------
create or replace function log_user_login()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform write_audit_log('user_login', 'profile', auth.uid(), null, null);
end;
$$;

revoke execute on function log_user_login() from public;
grant execute on function log_user_login() to authenticated;

-- ---------------------------------------------------------------------------
-- 15. admin_get_operations_kpis — reusable reporting service
-- ---------------------------------------------------------------------------
create or replace function admin_get_operations_kpis(
  p_since timestamptz default now() - interval '30 days',
  p_until timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_completed integer;
  v_cancelled integer;
  v_exceptions integer;
  v_avg_delivery_minutes numeric;
  v_avg_pickup_delay_minutes numeric;
  v_on_time integer;
  v_late integer;
  v_courier_count integer;
  v_courier_available integer;
  v_courier_busy integer;
  v_courier_offline integer;
  v_courier_break integer;
  v_facility_volume jsonb;
  v_courier_volume jsonb;
  v_exceptions_by_type jsonb;
  v_deliveries_by_hour jsonb;
  v_completion_trend jsonb;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'kpis', null);
  end if;

  select count(*) into v_total from deliveries where created_at between p_since and p_until;

  select count(*) into v_completed
  from deliveries where status = 'delivered' and delivered_at between p_since and p_until;

  select count(*) into v_cancelled
  from deliveries where status = 'cancelled' and cancelled_at between p_since and p_until;

  select count(*) into v_exceptions
  from exceptions where created_at between p_since and p_until;

  select avg(extract(epoch from (delivered_at - created_at)) / 60.0) into v_avg_delivery_minutes
  from deliveries
  where status = 'delivered' and delivered_at between p_since and p_until;

  select avg(extract(epoch from (picked_up_at - created_at)) / 60.0) into v_avg_pickup_delay_minutes
  from deliveries
  where picked_up_at is not null and delivered_at between p_since and p_until;

  select
    count(*) filter (
      where d.delivered_at <= d.created_at + make_interval(mins => r.delivery_minutes)
    ),
    count(*) filter (
      where d.delivered_at > d.created_at + make_interval(mins => r.delivery_minutes)
    )
  into v_on_time, v_late
  from deliveries d
  join sla_rules r on r.urgency = d.urgency
  where d.status = 'delivered' and d.delivered_at between p_since and p_until;

  select count(*) into v_courier_count from couriers where active;

  -- Snapshot counts (current state, not date-ranged) — Courier Utilization
  -- and the Available/Busy/Offline/Break dashboard breakdown are inherently
  -- point-in-time metrics, unlike the rest of this RPC's since/until window.
  select
    count(*) filter (where availability_status = 'available'),
    count(*) filter (where availability_status = 'busy'),
    count(*) filter (where availability_status = 'offline'),
    count(*) filter (where availability_status = 'break')
  into v_courier_available, v_courier_busy, v_courier_offline, v_courier_break
  from couriers
  where active;

  select coalesce(jsonb_agg(row), '[]'::jsonb) into v_facility_volume
  from (
    select f.name as facility, count(*) as count
    from deliveries d
    join facilities f on f.id = d.facility_id
    where d.created_at between p_since and p_until
    group by f.name
    order by count desc
    limit 10
  ) row;

  select coalesce(jsonb_agg(row), '[]'::jsonb) into v_courier_volume
  from (
    select p.full_name as courier, count(*) as count
    from deliveries d
    join couriers c on c.id = d.assigned_courier_id
    join profiles p on p.id = c.profile_id
    where d.created_at between p_since and p_until
    group by p.full_name
    order by count desc
    limit 10
  ) row;

  select coalesce(jsonb_agg(row), '[]'::jsonb) into v_exceptions_by_type
  from (
    select exception_type::text as type, count(*) as count
    from exceptions
    where created_at between p_since and p_until
    group by exception_type
    order by count desc
  ) row;

  select coalesce(jsonb_agg(row order by row.hour), '[]'::jsonb) into v_deliveries_by_hour
  from (
    select extract(hour from created_at)::int as hour, count(*) as count
    from deliveries
    where created_at between p_since and p_until
    group by extract(hour from created_at)
  ) row;

  -- Daily completed-vs-cancelled trend across the requested window. Bounded
  -- by the caller's own since/until — a deliberately wide custom range (the
  -- brief's "Custom Range" filter) will generate a proportionally larger
  -- series, same as any other date-ranged report.
  select coalesce(jsonb_agg(row order by row.date), '[]'::jsonb) into v_completion_trend
  from (
    select
      to_char(day, 'YYYY-MM-DD') as date,
      coalesce(comp.count, 0) as completed,
      coalesce(canc.count, 0) as cancelled
    from generate_series(date_trunc('day', p_since), date_trunc('day', p_until), interval '1 day') as days(day)
    left join (
      select date_trunc('day', delivered_at) as day, count(*) as count
      from deliveries
      where status = 'delivered' and delivered_at between p_since and p_until
      group by date_trunc('day', delivered_at)
    ) comp on comp.day = days.day
    left join (
      select date_trunc('day', cancelled_at) as day, count(*) as count
      from deliveries
      where status = 'cancelled' and cancelled_at between p_since and p_until
      group by date_trunc('day', cancelled_at)
    ) canc on canc.day = days.day
  ) row;

  return jsonb_build_object(
    'success', true,
    'errorCode', null,
    'kpis', jsonb_build_object(
      'since', p_since,
      'until', p_until,
      'totalDeliveries', v_total,
      'completed', v_completed,
      'cancelled', v_cancelled,
      'exceptions', v_exceptions,
      'completedPercent', case when v_total > 0 then round(v_completed::numeric / v_total * 100, 1) else 0 end,
      'cancelledPercent', case when v_total > 0 then round(v_cancelled::numeric / v_total * 100, 1) else 0 end,
      'exceptionPercent', case when v_total > 0 then round(v_exceptions::numeric / v_total * 100, 1) else 0 end,
      'avgDeliveryMinutes', round(coalesce(v_avg_delivery_minutes, 0), 1),
      'avgPickupDelayMinutes', round(coalesce(v_avg_pickup_delay_minutes, 0), 1),
      'onTimeCount', coalesce(v_on_time, 0),
      'lateCount', coalesce(v_late, 0),
      'onTimePercent', case
        when coalesce(v_on_time, 0) + coalesce(v_late, 0) > 0
        then round(v_on_time::numeric / (v_on_time + v_late) * 100, 1)
        else 0
      end,
      'activeCourierCount', v_courier_count,
      'availableCourierCount', coalesce(v_courier_available, 0),
      'busyCourierCount', coalesce(v_courier_busy, 0),
      'offlineCourierCount', coalesce(v_courier_offline, 0),
      'breakCourierCount', coalesce(v_courier_break, 0),
      'courierUtilizationPercent', case
        when v_courier_count > 0 then round(coalesce(v_courier_busy, 0)::numeric / v_courier_count * 100, 1)
        else 0
      end,
      'topFacilities', v_facility_volume,
      'deliveriesPerCourier', v_courier_volume,
      'exceptionsByType', v_exceptions_by_type,
      'deliveriesByHour', v_deliveries_by_hour,
      'completionTrend', v_completion_trend
    )
  );
end;
$$;

revoke execute on function admin_get_operations_kpis(timestamptz, timestamptz) from public;
grant execute on function admin_get_operations_kpis(timestamptz, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- 16. admin_get_sla_overview
-- ---------------------------------------------------------------------------
create or replace function admin_get_sla_overview()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if auth_role() <> 'admin' then
    return jsonb_build_object('success', false, 'errorCode', 'NOT_AUTHORIZED', 'deliveries', null);
  end if;

  select coalesce(jsonb_agg(row), '[]'::jsonb) into v_result
  from (
    select
      d.id as "deliveryId",
      d.status,
      d.urgency,
      extract(epoch from (now() - d.created_at)) / 60.0 as "elapsedMinutes",
      r.delivery_minutes as "thresholdMinutes",
      case
        when extract(epoch from (now() - d.created_at)) / 60.0 > r.delivery_minutes then 'red'
        when extract(epoch from (now() - d.created_at)) / 60.0 > r.delivery_minutes * 0.8 then 'yellow'
        else 'green'
      end as "slaStatus"
    from deliveries d
    join sla_rules r on r.urgency = d.urgency
    where d.status in ('requested', 'assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_dropoff', 'exception')
    order by "elapsedMinutes" desc
  ) row;

  return jsonb_build_object('success', true, 'errorCode', null, 'deliveries', v_result);
end;
$$;

revoke execute on function admin_get_sla_overview() from public;
grant execute on function admin_get_sla_overview() to authenticated;
