-- Phase 6.1: Proof of Delivery Production Hardening.
--
-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent. Also appended verbatim to
-- supabase/schema.sql so fresh installs get it without needing this file.
-- Does not touch 0001-0004. Does not change the courier proof workflow's
-- business rule (photo + signature + confirmation, server-verified) — it
-- hardens the existing implementation: multi-photo support, photo/signature
-- metadata, signature quality validation, pre-verification storage
-- integrity checks, and a retention-ready archived flag.
--
-- What this adds:
--   1. proof_files: width/height/orientation/image_hash columns, an
--      `archived`/`archived_at` pair for a future retention workflow (never
--      set by application code yet — see docs/SECURITY_GUIDE.md), and a
--      trigger enforcing at most 10 photo  per delivery (a rule a plain
--      CHECK constraint can't express, since rowsit's cross-row).
--   2. courier_finalize_proof_upload: accepts optional photo metadata
--      (width/height/image_hash, validated/bounded, never blindly trusted)
--      and, for signatures, required quality-validation inputs
--      (stroke count / path length / bounding box) — a signature with too
--      little actual drawing is rejected server-side with
--      SIGNATURE_TOO_SMALL, not just blocked client-side.
--   3. courier_remove_proof_photo: new RPC letting a courier remove a photo
--      they've already finalized-uploaded, but only before the delivery is
--      marked delivered (i.e. before proof becomes the permanent record).
--      Once verified/delivered, no delete path exists for any role — see
--      courier_verify_proof_and_mark_delivered, unchanged in this regard.
--   4. courier_verify_proof_and_mark_delivered: now re-validates every proof
--      file's storage object (exists, mime type matches, file size matches,
--      path belongs to this delivery) immediately before marking delivered
--      — not just the photo/signature counts. Fails closed
--      (PROOF_INTEGRITY_FAILED) if anything doesn't match.

-- ---------------------------------------------------------------------------
-- 1. Extend proof_files
-- ---------------------------------------------------------------------------

alter table proof_files
  add column if not exists width integer,
  add column if not exists height integer,
  add column if not exists orientation text,
  add column if not exists image_hash text,
  add column if not exists archived boolean not null default false,
  add column if not exists archived_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'proof_files_width_check') then
    alter table proof_files add constraint proof_files_width_check
      check (width is null or (width > 0 and width <= 10000));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'proof_files_height_check') then
    alter table proof_files add constraint proof_files_height_check
      check (height is null or (height > 0 and height <= 10000));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'proof_files_orientation_check') then
    alter table proof_files add constraint proof_files_orientation_check
      check (orientation is null or orientation in ('portrait', 'landscape', 'square'));
  end if;

  -- 64 lowercase hex characters — a SHA-256 digest. Format-validated only;
  -- see the RPC comment below for why the hash itself is never treated as
  -- authoritative for anything beyond "well-formed" (no duplicate-detection
  -- logic is implemented this phase).
  if not exists (select 1 from pg_constraint where conname = 'proof_files_image_hash_check') then
    alter table proof_files add constraint proof_files_image_hash_check
      check (image_hash is null or image_hash ~ '^[a-f0-9]{64}$');
  end if;
end $$;

-- At most 10 photos per delivery. A plain CHECK constraint can't express a
-- cross-row rule, so this is a trigger — the RPC-level count check below is
-- the primary UX path (returns a structured PHOTO_LIMIT_REACHED error); this
-- is the DB-level backstop, same "belt and suspenders" pattern as the
-- mime/size CHECK constraints alongside their RPC-level validation.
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

drop trigger if exists proof_files_photo_limit on proof_files;
create trigger proof_files_photo_limit
  before insert on proof_files
  for each row execute function enforce_proof_photo_limit();

-- ---------------------------------------------------------------------------
-- 2. courier_finalize_proof_upload — add metadata + signature-quality checks
-- ---------------------------------------------------------------------------
--
-- New optional parameters (defaulted so this remains callable exactly as
-- before for any in-flight client): width/height/image_hash describe the
-- uploaded image; stroke_count/path_length/bbox_width/bbox_height are
-- signature-only quality-validation inputs. Orientation is never accepted
-- directly from the client — it's derived server-side from width/height,
-- the one piece of this metadata Postgres can compute itself without an
-- image-decoding extension. Width/height/hash are still just validated
-- client input, not independently re-derived — true server-side derivation
-- would require a Storage-triggered Edge Function with an image library,
-- which is out of scope for this phase (see docs/ROADMAP.md).
--
-- Postgres identifies a function by name AND parameter list — since this
-- adds new parameters, `create or replace function` below does NOT replace
-- the old 5-parameter (0004) version, it creates a second overload
-- alongside it. That old version has none of this phase's validation (no
-- metadata bounds-checking, no photo limit, no signature-quality check), so
-- it must be dropped explicitly, not left reachable.
drop function if exists courier_finalize_proof_upload(
  uuid, proof_file_type, text, text, bigint
);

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

  -- Signature quality: fail closed. A signature proof call missing any of
  -- these inputs, or falling under the minimum thresholds, is rejected —
  -- the client's own pre-check (see SignatureCaptureModal) is a UX
  -- convenience only, never trusted as the actual gate.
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

-- ---------------------------------------------------------------------------
-- 3. courier_remove_proof_photo — remove an unsubmitted photo
-- ---------------------------------------------------------------------------
--
-- "Unsubmitted" here means: before the delivery has been verified/marked
-- delivered. Once courier_verify_proof_and_mark_delivered succeeds, proof
-- becomes the permanent record and no delete path exists for any role (see
-- docs/SECURITY_GUIDE.md's retention policy). This RPC hard-deletes the
-- proof_files row (the underlying Storage object is left in place —
-- consistent with the existing orphaned-retake limitation already
-- documented — nothing in the app references an orphaned object). SECURITY
-- DEFINER: couriers have no direct DELETE grant on proof_files (no RLS
-- policy permits it), matching the pattern used for every other
-- state-changing proof/delivery operation.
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

-- ---------------------------------------------------------------------------
-- 4. courier_verify_proof_and_mark_delivered — pre-verification storage integrity
-- ---------------------------------------------------------------------------
--
-- Adds a re-validation pass over every proof_files row for this delivery
-- immediately before marking it delivered: the referenced storage object
-- must exist, its recorded mime type and size must match what Storage
-- itself reports, and its path must belong to this delivery. This closes
-- the gap where a proof_files row could in principle survive a partial
-- failure or manual tampering while its underlying object no longer matches
-- — the function fails closed (PROOF_INTEGRITY_FAILED) rather than trusting
-- the proof_files row alone, same as it already did for photo/signature
-- counts.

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
