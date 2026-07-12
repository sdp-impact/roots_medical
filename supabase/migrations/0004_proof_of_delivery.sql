-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent (create or replace /
-- add column if not exists / existence-checked policy and bucket creation).
-- This is also appended verbatim to supabase/schema.sql so fresh installs
-- get it without needing this file. Does not touch 0001, 0002, or 0003.
--
-- What this adds:
--   1. Extends `proof_files` with mime_type/file_size_bytes/captured_at,
--      validation constraints, and a one-signature-per-delivery index.
--   2. Extends `deliveries` with proof-verification columns
--      (courier_confirmed, recipient_name, delivery_notes,
--      proof_verified_at, proof_verified_by).
--   3. Creates the private `delivery-proofs` Storage bucket + RLS policies
--      on storage.objects mirroring the existing deliveries visibility rule.
--   4. Four new RPCs: courier_create_proof_upload,
--      courier_finalize_proof_upload, courier_get_delivery_proof_status,
--      courier_verify_proof_and_mark_delivered.
--   5. MODIFIES courier_update_delivery_status (0002) to remove
--      `en_route_to_dropoff -> delivered` from its allowed transitions —
--      that transition now happens ONLY through
--      courier_verify_proof_and_mark_delivered, which enforces the proof
--      requirement. This is a deliberate, documented change to an existing
--      function (via `create or replace`, not an edit to a prior migration
--      file) — without it, a courier could bypass proof capture entirely by
--      calling the old RPC directly with p_next_status = 'delivered'.

-- ---------------------------------------------------------------------------
-- 1. Extend proof_files
-- ---------------------------------------------------------------------------
--
-- Reuses the existing `photo`/`signature` proof_file_type values rather than
-- introducing new ones — they already mean exactly what this phase needs.

alter table proof_files
  add column if not exists mime_type text,
  add column if not exists file_size_bytes bigint,
  add column if not exists captured_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'proof_files_mime_type_check'
  ) then
    alter table proof_files
      add constraint proof_files_mime_type_check
      check (mime_type is null or mime_type in ('image/jpeg', 'image/png'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'proof_files_file_size_check'
  ) then
    alter table proof_files
      add constraint proof_files_file_size_check
      check (file_size_bytes is null or (file_size_bytes > 0 and file_size_bytes <= 10485760));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'proof_files_storage_path_unique'
  ) then
    alter table proof_files
      add constraint proof_files_storage_path_unique unique (storage_path);
  end if;
end $$;

-- At most one signature per delivery (explicit versioning is not
-- implemented this phase — courier_finalize_proof_upload deletes any prior
-- signature row before inserting a new one; this index is the DB-level
-- backstop for that rule).
create unique index if not exists proof_files_one_signature_per_delivery
  on proof_files (delivery_id)
  where file_type = 'signature';

create index if not exists proof_files_file_type_idx on proof_files (file_type);
create index if not exists proof_files_created_at_idx on proof_files (created_at);

-- ---------------------------------------------------------------------------
-- 2. Extend deliveries with proof-verification metadata
-- ---------------------------------------------------------------------------
--
-- Added directly to `deliveries` rather than a new sidecar table — this is
-- inherently 1:1 data (one verification outcome per delivery), and a
-- separate table would just be an extra join for no benefit.

alter table deliveries
  add column if not exists courier_confirmed boolean not null default false,
  add column if not exists recipient_name text,
  add column if not exists delivery_notes text,
  add column if not exists proof_verified_at timestamptz,
  add column if not exists proof_verified_by uuid references profiles (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. Storage: private bucket + RLS
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('delivery-proofs', 'delivery-proofs', false)
on conflict (id) do nothing;

-- storage.objects is a Supabase-managed table, owned by supabase_storage_admin
-- on hosted Supabase — RLS is already enabled on it by Supabase itself, and a
-- migration running as a non-owner role cannot ALTER TABLE it (fails with
-- "must be owner of table objects", 42501). Only CREATE POLICY is needed
-- (and permitted) here; do not attempt to enable/disable/force RLS or change
-- ownership on storage.objects or storage.buckets.

-- Path convention: {deliveryId}/{proofType}/{uuid}.{ext} — no recipient
-- names, phone numbers, or addresses ever appear in a storage path.
-- (storage.foldername(name))[1] is the first path segment, i.e. the
-- delivery id, which is what both policies below check ownership against.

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
-- perspective (a "retake" before finalizing just creates a new path and
-- leaves the old object unreferenced — see docs/ARCHITECTURE.md for the
-- documented cleanup limitation). No client-facing delete flow exists.

-- ---------------------------------------------------------------------------
-- 4. courier_create_proof_upload — authorize a path before upload
-- ---------------------------------------------------------------------------
--
-- SECURITY INVOKER (default): the caller only needs to SELECT their own
-- assigned delivery, which deliveries_select already permits — no
-- elevated privilege is required just to hand back a generated path.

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

  -- Proof capture is only meaningful on the final leg before delivery.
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

-- ---------------------------------------------------------------------------
-- 5. courier_finalize_proof_upload — persist the proof_files row
-- ---------------------------------------------------------------------------
--
-- SECURITY INVOKER: relies on the existing proof_files_insert RLS policy
-- (already permits the assigned courier). Re-validates ownership, delivery
-- state, and that the storage path actually belongs to this delivery/proof
-- type — and, critically, that the object was actually uploaded (queries
-- storage.objects; a path the client never uploaded to fails here rather
-- than being trusted).

create or replace function courier_finalize_proof_upload(
  p_delivery_id uuid,
  p_proof_type proof_file_type,
  p_storage_path text,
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
  v_expected_prefix text;
  v_object_exists boolean;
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

  -- Only one active signature per delivery — supersede, don't accumulate.
  if p_proof_type = 'signature' then
    delete from proof_files where delivery_id = p_delivery_id and file_type = 'signature';
  end if;

  insert into proof_files (delivery_id, uploaded_by, file_type, storage_path, mime_type, file_size_bytes)
  values (p_delivery_id, auth.uid(), p_proof_type, p_storage_path, p_mime_type, p_file_size_bytes)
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
        'capturedAt', p.captured_at,
        'createdAt', p.created_at
      )
      from proof_files p
      where p.id = v_proof_id
    )
  );
end;
$$;

revoke execute on function courier_finalize_proof_upload(uuid, proof_file_type, text, text, bigint) from public;
grant execute on function courier_finalize_proof_upload(uuid, proof_file_type, text, text, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. courier_get_delivery_proof_status — read-only readiness summary
-- ---------------------------------------------------------------------------
--
-- Returns null (not a structured error) when the delivery doesn't exist or
-- isn't the caller's — same "not found and not yours are indistinguishable"
-- convention as courier_get_assigned_deliveries().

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

-- ---------------------------------------------------------------------------
-- 7. courier_verify_proof_and_mark_delivered — atomic completion
-- ---------------------------------------------------------------------------
--
-- SECURITY DEFINER: required for the same reason as
-- courier_update_delivery_status — couriers have no direct UPDATE grant on
-- deliveries, so this is the only path that can write status = 'delivered'.
-- This function, not courier_update_delivery_status, is now the ONLY way a
-- delivery reaches 'delivered' (see the modification below).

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
-- 8. Modify courier_update_delivery_status: remove the delivered bypass
-- ---------------------------------------------------------------------------
--
-- Was: assigned -> en_route_to_pickup -> picked_up -> en_route_to_dropoff -> delivered
-- Now: assigned -> en_route_to_pickup -> picked_up -> en_route_to_dropoff (stop)
-- The final leg to 'delivered' happens exclusively through
-- courier_verify_proof_and_mark_delivered(), above.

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
