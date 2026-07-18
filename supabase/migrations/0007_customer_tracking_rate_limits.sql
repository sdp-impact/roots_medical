-- Phase 7.1: Customer Tracking Abuse Protection and Rate-Limit Hardening.
--
-- Incremental migration for existing projects. Safe to run on its own in the
-- SQL Editor — every statement here is idempotent. Also appended verbatim to
-- supabase/schema.sql so fresh installs get it without needing this file.
-- Does not touch 0001-0006. Does not change any Phase 7 customer-visible
-- field, privacy rule, token format, expiry, or revocation behavior — it
-- hardens the entry point in front of it.
--
-- What this adds:
--   1. customer_tracking_access_attempts: a privacy-conscious access log.
--      Never stores the raw token (only its SHA-256 hash) or the raw IP
--      (only an HMAC fingerprint computed OUTSIDE the database, in the new
--      Edge Function, using a secret that never touches Postgres). RLS
--      enabled with ZERO policies — no role, including admin/authenticated,
--      has direct table access; every read/write goes through a SECURITY
--      DEFINER function below.
--   2. customer_tracking_rate_limit_config(): centralizes every threshold
--      in one place, documented, instead of scattering magic numbers.
--   3. log_customer_tracking_attempt(): the only way a row can be inserted
--      into the access-attempts table (SECURITY DEFINER, service_role only).
--   4. customer_get_delivery_tracking_internal(): the new sole path to a
--      tracking lookup. Not reachable by anon OR authenticated — only by
--      service_role, i.e. only from inside the new Edge Function
--      (supabase/functions/customer-tracking). Serializes concurrent
--      requests for the same IP fingerprint with an advisory lock, applies
--      volume + escalating-failure + token-specific rate limits BEFORE
--      doing any lookup, and logs every attempt, including blocked ones.
--   5. customer_get_delivery_tracking(): the OLD Phase 7 public RPC is
--      REVOKED from anon and authenticated — it is no longer reachable by
--      any client. Left installed (not dropped) for reference; it is
--      superseded, not removed, matching this project's preference for
--      revoking access over deleting code.
--   6. admin_get_tracking_abuse_summary(): a restricted, admin-only,
--      aggregate-only view into the access log (counts by outcome over a
--      time window) — never raw rows, never IP fingerprints, never tokens.
--   7. cleanup_customer_tracking_access_attempts(): a retention function,
--      NOT scheduled by this migration (pg_cron availability cannot be
--      assumed — see docs/ARCHITECTURE.md for how to schedule it if your
--      project has pg_cron enabled).

-- ---------------------------------------------------------------------------
-- 1. customer_tracking_access_attempts
-- ---------------------------------------------------------------------------

create table if not exists customer_tracking_access_attempts (
  id uuid primary key default gen_random_uuid(),
  requested_at timestamptz not null default now(),
  -- HMAC-SHA256(secret, normalized IP), computed in the Edge Function using
  -- a secret that is never sent to or stored in Postgres. NOT a plain hash
  -- of the IP — IPv4 space (2^32) is small enough that an unsalted/unkeyed
  -- hash would be reversible by brute force; an HMAC with a server-only key
  -- is not.
  ip_fingerprint text not null,
  -- SHA-256 of the presented token — same hash already used by
  -- delivery_tracking_links.token_hash. Never the raw token.
  token_hash text,
  outcome text not null check (outcome in ('success', 'invalid_token', 'revoked', 'expired', 'rate_limited', 'locked')),
  -- Not a raw User-Agent string — a short, low-cardinality fingerprint
  -- computed client-side (Edge Function), optional, low sensitivity.
  user_agent_fingerprint text,
  response_time_ms integer
);

create index if not exists customer_tracking_access_attempts_ip_time_idx
  on customer_tracking_access_attempts (ip_fingerprint, requested_at);
create index if not exists customer_tracking_access_attempts_token_time_idx
  on customer_tracking_access_attempts (token_hash, requested_at);
create index if not exists customer_tracking_access_attempts_outcome_time_idx
  on customer_tracking_access_attempts (outcome, requested_at);

alter table customer_tracking_access_attempts enable row level security;

-- Deliberately NO policies of any kind. No role — anon, authenticated,
-- admin, facility, courier — has direct SELECT/INSERT/UPDATE/DELETE on this
-- table. Every access goes through a SECURITY DEFINER function, which
-- bypasses RLS by running as the table owner. This is stricter than every
-- other table in this schema (which at least grant admin full access) —
-- justified because this table exists purely for abuse detection, not
-- operational use, and even admin only ever needs aggregates, never raw
-- rows (see admin_get_tracking_abuse_summary below).

-- ---------------------------------------------------------------------------
-- 2. Rate-limit configuration — centralized, documented, single source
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
-- 3. log_customer_tracking_attempt — the only insert path for the log table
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
-- 4. customer_get_delivery_tracking_internal — rate-limited lookup gateway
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
-- 5. Lock down the old Phase 7 public RPC
-- ---------------------------------------------------------------------------
--
-- customer_get_delivery_tracking(text) (Phase 7, 0006) is superseded by
-- customer_get_delivery_tracking_internal above, reachable only through the
-- new Edge Function gateway. Revoked from every client-facing role — left
-- installed, not dropped, purely for reference.

revoke execute on function customer_get_delivery_tracking(text) from anon;
revoke execute on function customer_get_delivery_tracking(text) from authenticated;

-- ---------------------------------------------------------------------------
-- 6. admin_get_tracking_abuse_summary — aggregate-only operational visibility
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
-- 7. Retention — NOT scheduled by this migration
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
