# Database & API/RPC Reference — Roots Medical Courier

**Version:** 1.0 (first written during Phase 5). Source of truth for schema is `supabase/schema.sql`; this document summarizes and explains it.

## Tables

| Table | Purpose |
|---|---|
| `profiles` | One row per `auth.users` row. `role` (`facility_user`/`courier`/`admin`), `facility_id` (nullable, facility users only). Auto-created by the `handle_new_user()` trigger on signup. |
| `facilities` | Healthcare facilities that request deliveries. |
| `couriers` | One row per courier, linked to `profiles` via `profile_id`. `active` = account enabled (not live presence). |
| `deliveries` | The core delivery record — pickup/dropoff details, `item_type`, `urgency`, `status`, timestamps. |
| `delivery_events` | Append-only chain-of-custody log, one row per assignment/transition. |
| `proof_files` | Schema exists; unused by the app so far (no upload flow built yet). |
| `exceptions` | Schema exists; unused by the app so far (no reporting flow built yet). |
| `invoices` | Schema exists; unused by the app so far. |

### Enums

`profile_role`, `delivery_status`, `delivery_urgency`, `delivery_item_type`, `proof_file_type`, `invoice_status` — see `supabase/schema.sql` for exact values.

## RPCs

All RPCs are revoked from `public` and granted to `authenticated` only.

### `courier_sign_out_precheck()`
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY DEFINER` (RLS-bypassing; necessary because it needs to count deliveries/read couriers regardless of the caller's own row-level access, and is the sole gate for a security-relevant decision).
- **Returns:** `jsonb` — `{ canSignOut: boolean, activeDeliveries: number, accountActive: boolean | null }`.
- Never raises for the expected "has active deliveries" case — only unexpected DB failures raise.

### `courier_get_assigned_deliveries(p_delivery_id uuid default null)`
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`; the caller can never pass another courier's id.
- **Privilege:** `SECURITY INVOKER` (default) — the existing `deliveries_select` RLS policy already permits this read, so no elevated privilege is used.
- **Returns:** `setof jsonb`, each row a curated courier-facing projection (camelCase; excludes `facility_id`, `requested_by`, `chain_of_custody_required` — not needed by the courier client). Omitting `p_delivery_id` returns the full job list; supplying it returns that one delivery, or zero rows if it doesn't exist or isn't the caller's — the same result either way, so a courier can't distinguish "not found" from "not yours."
- Ordered by urgency tier, then status-progress tier (closer to completion first), then `updated_at`.

### `courier_update_delivery_status(p_delivery_id uuid, p_next_status delivery_status)`
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY DEFINER` — necessary. Couriers have **no direct `UPDATE` grant** on `deliveries` (see `deliveries_update` RLS policy, Phase 4); this function is the sole path for a courier to change a delivery's status, and it performs its own ownership + transition validation before writing.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_TRANSITION'|null, delivery: <same shape as courier_get_assigned_deliveries> | null }`.
- Locks the target row (`for update`) before validating, closing a race between two concurrent transition attempts.
- Writes the `deliveries` update and the corresponding `delivery_events` insert in one transaction (atomic).

### `admin_assign_courier_to_delivery(p_delivery_id uuid, p_courier_id uuid)`
- **Auth:** explicit `auth_role() = 'admin'` check inside the function.
- **Privilege:** `SECURITY INVOKER` — an admin already has direct `UPDATE`/`INSERT` rights via RLS; this function exists for atomicity (one RPC call = one transaction) and a clean structured-rejection contract, not privilege escalation.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'COURIER_NOT_FOUND'|null, delivery: <raw deliveries row via to_jsonb> | null }`.
- Distinguishes a fresh assignment from a reassignment (previous `assigned_courier_id` was non-null and different) and records the corresponding `event_type` (`courier_assigned` vs. `courier_reassigned`).
- Replaces the pre-Phase-5 pattern of two separate client calls (`update` then `insert`), which could leave an assignment with no audit event if the second call failed.

### Auth helper functions (not directly callable by clients as RPCs — used inside RLS policies)
`auth_role()`, `auth_facility_id()`, `auth_courier_id()` — all `SECURITY DEFINER`, `stable`, resolve the caller's own `profiles`/`couriers` row without recursing back into the RLS policy being evaluated.

## Row Level Security summary

| Table | Facility user | Courier | Admin |
|---|---|---|---|
| `profiles` | own row only | own row only | all |
| `facilities` | own facility | — | all |
| `couriers` | — | own row | all |
| `deliveries` | own facility's rows (select, insert, update) | assigned-to-them rows (select only — **no direct update**, see below) | all (select, insert, update) |
| `delivery_events` | visible if parent delivery visible (select, insert) | visible if parent delivery visible (select, insert) | all |
| `invoices` | own facility (select) | — | all |

**Phase 5 change:** the `deliveries_update` policy's courier branch was removed. Before Phase 5, a courier could `UPDATE` their assigned delivery's `status` column directly via PostgREST to *any* value — RLS scoped *which rows*, not *which values*. Since `courier_update_delivery_status()` is `SECURITY DEFINER`, it's unaffected by this removal; it is now the only way a courier can change a delivery's status.

## Realtime publication

`deliveries` and `delivery_events` are added to the `supabase_realtime` publication (`supabase/migrations/0003_realtime_dispatch.sql`). Adding a table to this publication does not bypass RLS — Supabase Realtime evaluates each connected client's RLS-permitted rows before delivering a Postgres Changes event to them. See `ARCHITECTURE.md` for the one documented gap in this (visibility-loss events aren't delivered) and its mitigation.

`REPLICA IDENTITY` was left at its default for both tables — the app's Realtime usage treats every event as an invalidation signal, not a payload to diff, so the `OLD` row data plain `REPLICA IDENTITY` provides is not needed. A future phase doing payload-based optimistic updates would need `REPLICA IDENTITY FULL` on the relevant table first.

## Migration files

Applied in order, each idempotent and safe to re-run:

1. `0001_courier_sign_out_precheck.sql` — sign-out gate RPC (Phase 4 refinement round; current revision returns structured jsonb, not a raised exception).
2. `0002_courier_jobs.sql` — courier job list/detail RPC, courier status-transition RPC, first tightening of `deliveries_update` (removed the courier branch).
3. `0003_realtime_dispatch.sql` — atomic admin assignment RPC, Realtime publication membership for `deliveries`/`delivery_events`.

`supabase/schema.sql` is the cumulative source of truth for a fresh install — every migration's changes are also reflected there.
