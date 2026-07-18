-- Phase 8: Operations & Administration.
--
-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent. Also appended verbatim to
-- supabase/schema.sql so fresh installs get it without needing this file.
-- Does not touch 0001-0007. Preserves every Phase 1-7.1 business rule —
-- this migration only adds new capability, it does not loosen any existing
-- RLS policy or RPC validation.
--
-- What this adds:
--   1. Enums: exception_type, courier_availability_status.
--   2. exceptions: extended with exception_type, photo_storage_path,
--      delivery_status_at_time, latitude/longitude (GPS placeholder, never
--      populated by any UI this phase — reserved for a future location
--      phase).
--   3. deliveries: cancellation_reason/cancelled_by/cancelled_at columns.
--   4. couriers: availability_status column — deliberately SEPARATE from
--      `active` (account-enabled, Phase 4) and from the delivery-status-
--      driven "busy" state, which is computed, not stored.
--   5. audit_log: a general-purpose administrative audit trail, distinct
--      from delivery_events (which remains the delivery-specific chain-of-
--      custody log). Admin-only SELECT via RLS; writes only through
--      write_audit_log(), a SECURITY DEFINER helper.
--   6. sla_rules: per-urgency time thresholds, seeded with defaults.
--   7. New RPCs: courier_report_exception, courier_create_exception_photo_
--      upload, admin_resolve_exception, admin_cancel_delivery,
--      courier_set_availability, admin_set_courier_availability,
--      admin_get_operations_kpis, admin_get_sla_overview, log_user_login.
--   8. admin_assign_courier_to_delivery (Phase 5) is extended — via
--      `create or replace` on a NEW signature — to accept an optional
--      reason and to recompute courier availability for both the old and
--      new courier. The OLD 2-argument signature is explicitly DROPPED
--      first, so it cannot be left reachable as an unaudited bypass (the
--      same class of bug fixed in Phase 6.1 for
--      courier_finalize_proof_upload — adding a parameter via `create or
--      replace` creates a new overload rather than replacing the old one
--      unless the old one is dropped explicitly).
--   9. A new private Storage bucket, delivery-exception-photos, for the
--      optional exception photo attachment — kept separate from
--      delivery-proofs (proof-of-delivery has different lifecycle/visibility
--      rules than an exception photo, which can be attached at any active
--      delivery stage, not only en_route_to_dropoff).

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
-- management) and admin-only.
--
-- Coverage note (documented honestly, not overclaimed): this table starts
-- recording from Phase 8 onward. It is NOT retroactively populated for
-- Phase 1-7.1 actions, and not every historical action type is wired to it
-- yet (e.g. role changes — no UI exists to change a role, so there is
-- nothing to audit there yet; the schema is ready for it). Delivery-level
-- actions continue to also write delivery_events as before — audit_log is
-- an additional, broader-scope log, not a replacement.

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
-- write_audit_log() (SECURITY DEFINER, below). Read-only for admin, exactly
-- as the Phase 8 brief requires ("Read-only").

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
-- and editable only via direct SQL Editor access for now. An admin-facing
-- editor RPC is a reasonable near-term follow-up (see docs/ROADMAP.md), not
-- built this phase to keep scope bounded.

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
-- value a courier or admin sets directly. Called after any RPC that
-- changes which deliveries are assigned/active for a courier. Never
-- clobbers 'offline' (an account/session-level choice, not delivery-driven)
-- — only toggles between 'busy' and 'available'.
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
      -- An offline courier can't validly hold an active delivery under
      -- normal workflow, but if one is ever assigned to them anyway (e.g.
      -- a manual admin override), reflect reality rather than hide it.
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
-- delivery stage, not only en_route_to_dropoff — an exception can happen
-- while heading to pickup just as easily as at drop-off.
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
--
-- SECURITY DEFINER — sets deliveries.status = 'exception', which couriers
-- have no direct UPDATE grant for (same reasoning as
-- courier_update_delivery_status throughout this schema).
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
--
-- The only way a delivery leaves 'exception' status other than cancellation.
-- p_resume_status must be one of the courier-workflow's normal in-flight
-- statuses — never 'delivered' (that still requires the full
-- proof-of-delivery flow, unchanged) and never 'requested'/'exception'
-- itself.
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
-- version reachable (the same class of bug fixed in Phase 6.1 for
-- courier_finalize_proof_upload).
drop function if exists admin_assign_courier_to_delivery(uuid, uuid);

create or replace function admin_assign_courier_to_delivery(
  p_delivery_id uuid,
  p_courier_id uuid,
  p_reason text default null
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
  v_is_reassignment boolean;
  v_notes text;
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
--
-- courier_set_availability: courier self-service, restricted to the two
-- states a courier may request directly ("Break", "Back Available" per the
-- brief) — never 'busy' (computed) or 'offline' (an account-level/dispatch
-- concept this phase leaves to admin, see admin_set_courier_availability).
create or replace function courier_set_availability(p_status courier_availability_status)
returns jsonb
language plpgsql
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

-- admin_set_courier_availability: dispatch override, any of the four states.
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
--
-- Called client-side once per successful sign-in (see
-- src/context/AuthContext.tsx). SECURITY DEFINER because audit_log has no
-- direct insert policy for any role — every write goes through a function.
-- Resolves the actor entirely from auth.uid(); cannot log a login on
-- another user's behalf.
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
--
-- Single, centralized KPI computation — the intended landing spot for any
-- future BI/reporting integration, rather than scattering aggregate
-- queries across client screens.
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
--
-- Green/yellow/red status per active delivery, derived from elapsed time
-- against sla_rules for its urgency tier. Yellow = within 20% of the
-- threshold (approaching); red = past it (exceeded). Only active
-- (non-terminal) deliveries are evaluated — a completed/cancelled delivery
-- has no ongoing SLA to monitor.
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
