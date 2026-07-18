-- Courier profile consistency fix.
--
-- Discovered issue: a profiles row can exist with role = 'courier' and no
-- matching couriers row. Does NOT modify 0001-0009. Also appended verbatim
-- to supabase/schema.sql. Idempotent — safe to re-run.
--
-- ---------------------------------------------------------------------------
-- Root cause
-- ---------------------------------------------------------------------------
--
-- No code path in this project has ever created a couriers row — not
-- automatically, not through any admin UI or RPC. handle_new_user() (see
-- schema.sql, Phase 1/2) inserts exactly one row into profiles on signup,
-- with `role` taken from auth signup metadata (defaulting to
-- 'facility_user'); it never touches couriers, regardless of what role is
-- set. The app's own signUp() (src/context/AuthContext.tsx) never passes a
-- role at all. couriers has an admin-only INSERT RLS policy
-- (couriers_admin_insert), signaling the intent that an admin could create
-- courier rows, but no client code anywhere ever performs that insert —
-- app/admin/couriers.tsx is read-only plus availability management. So a
-- courier profile has only ever been provisionable by manually setting
-- profiles.role = 'courier' (via the Supabase Dashboard or direct SQL) and
-- then separately, manually inserting a matching couriers row — two
-- unenforced, unlinked steps. This is not an isolated glitch; it's the
-- systemic, expected outcome of a provisioning workflow that never enforced
-- the pairing. A diagnostic to find every such profile:
--
--   select p.id as profile_id, p.email, p.full_name, p.role, p.created_at
--   from profiles p
--   left join couriers c on c.profile_id = p.id
--   where p.role = 'courier' and c.id is null
--   order by p.created_at;
--
-- ---------------------------------------------------------------------------
-- Fix
-- ---------------------------------------------------------------------------
--
-- 1. A SECURITY DEFINER trigger function on profiles, firing after any
--    INSERT or after an UPDATE that touches the role column, which ensures
--    a matching couriers row exists whenever the profile's role is
--    'courier' — covering both a brand-new courier profile and an existing
--    profile promoted to courier from something else. It never fires, and
--    never inserts, for a profile whose role is not (or is no longer)
--    'courier'.
-- 2. A one-time backfill for every existing orphaned courier profile,
--    using the same on-conflict-safe insert.
--
-- Both the trigger and the backfill insert couriers rows starting
-- `active = false, availability_status = 'offline'` — never `true`/
-- `'available'`. A profiles.role change is not, by itself, evidence that an
-- account has been reviewed, has real vehicle/contact details on file, or
-- is ready to receive dispatches; making a courier immediately dispatchable
-- the moment a role column changes would let a data-entry action silently
-- grant real-world delivery eligibility. Activation stays a deliberate,
-- separate administrative action (admin_set_courier_availability, Phase 8),
-- exactly as it already is for every other courier today.
--
-- `on conflict (profile_id) do nothing` (backed by the existing
-- `couriers.profile_id ... not null unique` constraint, unchanged since
-- Phase 1) makes both the trigger and the backfill safe against ever
-- creating a duplicate row, and — critically — safe against ever touching
-- an existing courier's row: if a couriers row already exists for a
-- profile, both statements are a complete no-op. Neither `active` nor
-- `availability_status` nor any other column of an existing courier is
-- ever modified by this migration or this trigger, under any circumstance.

-- ---------------------------------------------------------------------------
-- 1. Trigger function
-- ---------------------------------------------------------------------------
create or replace function ensure_courier_row_for_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Fires for both INSERT (new profile whose initial role is 'courier')
  -- and UPDATE of role (promoted to 'courier' from something else). TG_OP
  -- is used instead of referencing OLD unconditionally, since OLD does not
  -- exist for an INSERT event.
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

-- ---------------------------------------------------------------------------
-- 2. Backfill — every existing profiles.role = 'courier' row with no
--    matching couriers row, as of right now.
-- ---------------------------------------------------------------------------
insert into couriers (profile_id, active, availability_status)
select p.id, false, 'offline'
from profiles p
left join couriers c on c.profile_id = p.id
where p.role = 'courier'
  and c.id is null
on conflict (profile_id) do nothing;
