-- Phase 7: Customer Experience, Live Tracking, and Delivery Visibility.
--
-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent. Also appended verbatim to
-- supabase/schema.sql so fresh installs get it without needing this file.
-- Does not touch 0001-0005.
--
-- Access model decision (see docs/BUSINESS_RULES.md and the Phase 7 delivery
-- report for the full rationale): this schema has no customer/contact
-- identity table and no customer role — `dropoff_contact_name`/
-- `dropoff_contact_phone` on `deliveries` are plain text fields, not linked
-- to any `auth.users` row. Building authenticated customer accounts would
-- require inventing a new identity system with no existing product
-- requirement to justify it. Per the Phase 7 brief's own instruction ("do
-- not create a fake dashboard" if accounts aren't supported), this phase
-- implements secure tracking-link access ONLY. Authenticated customer
-- accounts are documented as a future phase in docs/ROADMAP.md.
--
-- What this adds:
--   1. delivery_tracking_links: one row per issued tracking link. Stores
--      only a SHA-256 hash of the token, never the raw token — the raw
--      token is returned exactly once, at creation/regeneration time, and
--      is not recoverable afterward (matches "store only a token hash").
--   2. RLS: admin (all) / facility (own facility's deliveries) can SELECT
--      and — via the RPCs below — INSERT/UPDATE rows. No policy grants any
--      access to anon or authenticated-non-owner roles; the customer-facing
--      RPC (below) is the only anon-reachable path, and it is a narrow,
--      curated, token-gated function, not table access.
--   3. Three admin/facility-facing RPCs: create_delivery_tracking_link,
--      revoke_delivery_tracking_link, regenerate_delivery_tracking_link —
--      all SECURITY INVOKER (rely on the RLS policies below; no privilege
--      escalation needed since admin/facility already have the underlying
--      table rights this grants).
--   4. One customer-facing RPC: customer_get_delivery_tracking — SECURITY
--      DEFINER (required: anon has zero table access whatsoever, by
--      design), granted to `anon` in addition to `authenticated`. This is
--      the only anon-reachable RPC in the project. It returns a curated,
--      customer-safe projection only — see the function body for exactly
--      which fields, and docs/SECURITY_GUIDE.md for what is deliberately
--      excluded (courier contact info, full addresses, recipient
--      signature/photos, internal IDs, internal-only timeline events).
--   5. `delivery_events` gains three new event_type values (
--      tracking_link_created, tracking_link_revoked,
--      tracking_link_regenerated) written by the RPCs above for audit
--      purposes — the raw token is never included in the event or its
--      notes.

-- ---------------------------------------------------------------------------
-- 1. delivery_tracking_links
-- ---------------------------------------------------------------------------

create table if not exists delivery_tracking_links (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries (id) on delete cascade,
  -- SHA-256 hex digest of the raw token. The raw token itself is never
  -- persisted anywhere — see the RPCs below.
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

create index if not exists delivery_tracking_links_delivery_id_idx on delivery_tracking_links (delivery_id);
create index if not exists delivery_tracking_links_token_hash_idx on delivery_tracking_links (token_hash);

-- At most one active (non-revoked) link per delivery — regenerating always
-- revokes the previous one first (see regenerate_delivery_tracking_link).
-- This is a status check, not a time check, so it can be a plain partial
-- unique index (expiry is handled by the lookup RPC's WHERE clause, not by
-- uniqueness, since "expired" is not a fixed per-row fact an index could
-- enforce).
create unique index if not exists delivery_tracking_links_one_active_per_delivery
  on delivery_tracking_links (delivery_id)
  where not revoked;

alter table delivery_tracking_links enable row level security;

drop policy if exists "delivery_tracking_links_select" on delivery_tracking_links;
create policy "delivery_tracking_links_select" on delivery_tracking_links
  for select using (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

drop policy if exists "delivery_tracking_links_insert" on delivery_tracking_links;
create policy "delivery_tracking_links_insert" on delivery_tracking_links
  for insert with check (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

drop policy if exists "delivery_tracking_links_update" on delivery_tracking_links;
create policy "delivery_tracking_links_update" on delivery_tracking_links
  for update using (
    exists (
      select 1 from deliveries d
      where d.id = delivery_tracking_links.delivery_id
        and (auth_role() = 'admin' or d.facility_id = auth_facility_id())
    )
  );

-- No delete policy — links are revoked, never removed, preserving the audit
-- trail (same "never hard-delete a record of what happened" philosophy as
-- proof_files' retention rule; see docs/SECURITY_GUIDE.md).

-- ---------------------------------------------------------------------------
-- 2. create_delivery_tracking_link
-- ---------------------------------------------------------------------------
--
-- SECURITY INVOKER: relies on the delivery_tracking_links_insert policy
-- above, which already permits exactly this. Fails with ACTIVE_LINK_EXISTS
-- rather than silently returning the existing link's info, because the raw
-- token of an existing link is not recoverable — a caller who needs the
-- link again must use regenerate_delivery_tracking_link (which explicitly
-- invalidates the old one) rather than being handed a token they didn't
-- generate this call.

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

-- ---------------------------------------------------------------------------
-- 3. revoke_delivery_tracking_link
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 4. regenerate_delivery_tracking_link
-- ---------------------------------------------------------------------------
--
-- Atomically revokes any current active link and issues a new one — one
-- RPC call, one transaction, so there is no window where a delivery has
-- zero or two active links due to a partial failure.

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

-- ---------------------------------------------------------------------------
-- 5. customer_get_delivery_tracking — the sole anon-reachable RPC
-- ---------------------------------------------------------------------------
--
-- SECURITY DEFINER: required — anon has (and must keep having) zero direct
-- table access. This function is the entire public surface: it is
-- parameterized only by an opaque, high-entropy token, never a delivery ID,
-- and returns a curated projection, never a raw row. Granted to anon AND
-- authenticated (a signed-in courier/admin/facility user could also open a
-- tracking link, e.g. one they generated, without it needing their role's
-- own permissions).
--
-- Returns null-safe structured jsonb, never raises for an expected
-- (invalid/revoked/expired) case, and never differentiates "no such token"
-- from "malformed token" — both fall under INVALID_TOKEN, so a guesser
-- learns nothing about whether any token near their guess is real. Once a
-- token DOES hash-match a real row, distinguishing REVOKED/EXPIRED from
-- INVALID_TOKEN does not leak anything further: the caller already
-- possesses a real, previously-valid, cryptographically unguessable (256-
-- bit) token, which is not something an attacker enumerates their way into.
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

revoke execute on function customer_get_delivery_tracking(text) from public;
grant execute on function customer_get_delivery_tracking(text) to anon;
grant execute on function customer_get_delivery_tracking(text) to authenticated;
