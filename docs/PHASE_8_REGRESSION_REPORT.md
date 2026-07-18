# Phase 8 Regression Report — Assignment / Availability Permission Fix

**Status:** One critical regression fixed and code-traced-validated. Live execution against a real Supabase project still required before this is considered fully verified (see "Live testing still required" below). Other secondary hypotheses raised during the audit are explicitly **not** addressed by this report or by migration `0009` — see "Out of scope" below.

## Test environment

- No live Supabase project was available in this session. All validation is **code-traced**: reading the SQL, tracing Postgres's privilege-check model against the exact grant/revoke statements in the migrations, and reading the client call sites that invoke the affected RPCs. Nothing here was executed against a running database.
- Static tooling only: `npx tsc --noEmit`, `npx expo-doctor`, `npx expo export --platform web`.

## Baseline

- **Branch:** `phase-8-debug`
- **Baseline commit (`main`):** `5f952ff` ("phase 6 corrections, signature, picture, admin review")
- **Branch head at time of audit:** `1307049` ("wip: preserve Phase 7, 7.1, and Phase 8 for regression testing") — the single commit containing all of Phase 7, 7.1, and 8 relative to `main`
- **This fix:** `supabase/migrations/0009_phase8_regression_fixes.sql`, plus a synchronized edit to `supabase/schema.sql`. Migrations `0001`–`0008` were not modified.

## Issue found

| | |
|---|---|
| **Symptom** | Courier assignment and reassignment fail on every attempt with a generic error; the courier availability "Set Available" / "Go on Break" toggle fails on every attempt with a generic error. |
| **Affected roles** | Admin (assignment/reassignment), Courier (availability self-service) |
| **Affected screens/workflows** | `app/admin/delivery/[id].tsx` → `handleAssign` (Assignment/Reassignment, test steps H/O); `app/courier/profile.tsx` → `handleSetAvailability` (Courier availability, test step Q) |
| **Classification** | Permission/RLS failure (specifically: a Postgres function-execution grant gap, not an RLS policy gap) |
| **Severity** | Critical — blocks a core, previously-working dispatch workflow (assignment) and a new Phase 8 workflow (availability), unconditionally, on every call |
| **Confirmed by** | Code tracing only (SQL grant/revoke statements + Postgres's documented `SECURITY DEFINER`/`SECURITY INVOKER` execution model). Not yet confirmed by live execution. |

## Root cause

`supabase/migrations/0008_operations_administration.sql` added two internal helper functions:

- `write_audit_log(...)` — the sole insert path into `audit_log`.
- `recompute_courier_availability(uuid)` — recomputes a courier's `busy`/`available` state from their actual active-delivery count.

Both are declared `SECURITY DEFINER`, and both have `EXECUTE` explicitly revoked from `public`, `anon`, and `authenticated`, with **no grant back to any role**:

```sql
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from public;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from anon;
revoke execute on function write_audit_log(text, text, uuid, jsonb, jsonb) from authenticated;
```

This is correct **by design**, on the assumption that these helpers are only ever called from inside another `SECURITY DEFINER` function — because a `SECURITY DEFINER` function's body executes as the function's *owner*, and an owner implicitly has `EXECUTE` on functions it owns regardless of any `REVOKE`. Every Phase 8 RPC that calls these helpers follows that assumption **except two**, which `0008` left `SECURITY INVOKER` (no `security definer` clause), on the stated rationale that "an admin/courier already has the necessary rights via RLS":

- `admin_assign_courier_to_delivery(uuid, uuid, text)` — calls `write_audit_log()` once and `recompute_courier_availability()` twice, unconditionally, on every successful call.
- `courier_set_availability(courier_availability_status)` — calls `write_audit_log()` once, unconditionally, on every successful call.

### Why `SECURITY INVOKER` caused the failure

Under `SECURITY INVOKER`, a function's body — including every nested function call inside it — executes with the privileges of the actual calling Postgres role. For every real caller reaching an RPC through PostgREST/`supabase-js`, that role is `authenticated` (Supabase maps every logged-in user, regardless of their application-level `profiles.role`, to the same underlying Postgres role). Since `authenticated` has no `EXECUTE` grant on `write_audit_log` or `recompute_courier_availability`, and no `ALTER DEFAULT PRIVILEGES` statement exists anywhere in this schema to grant it implicitly, every call from inside these two `INVOKER` functions raised a genuine Postgres permission error — `permission denied for function write_audit_log` (or `recompute_courier_availability`) — which aborted the entire transaction (including the `deliveries`/`couriers` update and the `delivery_events` insert that had already been queued earlier in the same function body, since a `plpgsql` function is one transaction).

This was traced end-to-end into the client:

- `assignCourierToDelivery()` (`src/lib/adminQueries.ts:211`) and `courierSetAvailability()` (`src/lib/courierQueries.ts:1046`) both call `supabase.rpc(...)` and surface a non-null `error` on failure.
- `app/admin/delivery/[id].tsx`'s `handleAssign` and `app/courier/profile.tsx`'s `handleSetAvailability` both check `result.errorCode` first (none is ever returned here, since this is an unexpected Postgres error, not a structured rejection), then fall through to `result.error`, `console.warn` it, and show a generic user-facing error message.

So the user-visible behavior is: tap "Assign" or "Reassign" (or "Set Available"/"Go on Break") → brief loading state → generic error banner, every single time, with no way to succeed. Every other Phase 8 RPC that calls these two helpers (`courier_report_exception`, `admin_resolve_exception`, `admin_cancel_delivery`, `admin_set_courier_availability`, `log_user_login`) is itself `SECURITY DEFINER`, so the owner-execute bypass applied there and those were unaffected.

## Fix applied

`supabase/migrations/0009_phase8_regression_fixes.sql` converts both RPCs to `SECURITY DEFINER`, matching every other Phase 8 write RPC in this schema. Their nested helper calls then execute as the function owner and succeed, with **no grant of either helper to `authenticated` or `anon`** — `write_audit_log()`/`recompute_courier_availability()` remain exactly as internal-only as `0008` intended.

### `admin_assign_courier_to_delivery` — before / after

| | Before (`0008`) | After (`0009`) |
|---|---|---|
| Security mode | `SECURITY INVOKER` (default) | `SECURITY DEFINER` |
| `search_path` | `set search_path = public` (already fixed) | unchanged — `set search_path = public` |
| Authorization gate | `if auth_role() <> 'admin' then return NOT_AUTHORIZED` | `if auth_role() is distinct from 'admin' then return NOT_AUTHORIZED` |
| What enforced "admin only" on the actual writes | The explicit check above, **redundantly backstopped** by the `deliveries_update`/`delivery_events_insert` RLS policies' admin branches (since the function ran as the invoking `authenticated` role, RLS still applied to every `SELECT`/`UPDATE`/`INSERT` inside it) | The explicit check above **only** — RLS no longer applies to this function's body, since `SECURITY DEFINER` runs as the owner, who bypasses RLS |
| Delivery-state checks (`DELIVERY_NOT_FOUND`, `DELIVERY_LOCKED` for `delivered`/`cancelled`, `COURIER_NOT_FOUND`) | Present | Preserved verbatim, unchanged |
| Reassignment reason | Optional, recorded on `delivery_events`/`audit_log` when supplied | Preserved verbatim, unchanged |
| Audit logging | Attempted, **always failed** (permission denied) | Now succeeds |
| Availability recompute (outgoing + incoming courier) | Attempted, **always failed** (permission denied, same transaction as above) | Now succeeds |
| Grants | `revoke ... from public`, `grant ... to authenticated` | Unchanged |

### `courier_set_availability` — before / after

| | Before (`0008`) | After (`0009`) |
|---|---|---|
| Security mode | `SECURITY INVOKER` (default) | `SECURITY DEFINER` |
| `search_path` | `set search_path = public` (already fixed) | unchanged |
| Authorization gate | Target row resolved via `select id from couriers where profile_id = auth.uid()` — **no courier-id parameter exists**, so a caller can never name another courier's row | Unchanged — identical resolution, identical guarantee |
| What enforced "own row only" | The `couriers_update_own` RLS policy (`profile_id = auth.uid()`), redundant with the function's own row-resolution logic above | The function's own row-resolution logic **only** — and that was always sufficient on its own, since there is no parameter to substitute a different courier's id into |
| `NOT_A_COURIER`, `INVALID_STATUS`, `ALREADY_BUSY` checks | Present | Preserved verbatim, unchanged |
| Audit logging | Attempted, **always failed** (permission denied) | Now succeeds |
| Grants | `revoke ... from public`, `grant ... to authenticated` | Unchanged |

## Security analysis

**Why hardening `admin_assign_courier_to_delivery`'s auth check was necessary, not optional:** `auth_role() <> 'admin'` is NULL-unsafe SQL. `profiles.role` is `NOT NULL`, so `auth_role()` (`select role from profiles where id = auth.uid()`) only returns SQL `NULL` when the caller's `auth.uid()` matches no row in `profiles` at all — an orphaned/deleted-profile auth session, not a normal facility/courier/admin user (all of whom have a non-null `role`). `NULL <> 'admin'` evaluates to `NULL`, and a `plpgsql IF NULL THEN ... END IF` treats `NULL` as false, silently skipping the `NOT_AUTHORIZED` branch. Under the old `SECURITY INVOKER` version this was harmless in practice, because RLS's own `auth_role() = 'admin'` branch on `deliveries_update`/`delivery_events_insert` independently rejected the write regardless of what the explicit check did — RLS was a second, unrelated gate that happened to catch the same hole. Removing RLS from the path (the direct consequence of moving to `SECURITY DEFINER`) would have reopened that hole with nothing left to catch it, so the check was tightened to `IS DISTINCT FROM` (NULL-safe: treats an unresolvable role as "not admin") in the same migration, rather than shipping a new privilege-escalation path alongside the fix.

**Why `courier_set_availability` needed no equivalent hardening:** its target row is never named by the caller — it's derived exclusively from `couriers.profile_id = auth.uid()`, so there is no parameter through which a caller could ever reference another courier's row, with or without RLS in the execution path. RLS's `couriers_update_own` policy was already redundant with this function's own logic before this fix.

**What did not change:**
- No RLS policy was modified.
- `write_audit_log()` and `recompute_courier_availability()` remain `SECURITY DEFINER`, still revoked from `public`/`anon`/`authenticated`, still granted to no role — migration `0009` reaffirms (does not alter) this.
- No table gained a new grant. No client-side direct table write was introduced — both fixed RPCs still perform every write through the RPC itself, server-side, exactly as before.
- No `errorCode` value, response shape, or business rule changed. `DELIVERY_LOCKED` still blocks reassigning a `delivered`/`cancelled` delivery. `courier_set_availability` still cannot set `busy` or `offline`.
- `EXECUTE` grants on both fixed functions are unchanged from `0008`: revoked from `public`, granted to `authenticated` only. `anon` was never granted access to either (no anon RPC surface exists anywhere in this schema as of Phase 7.1 — this fix doesn't change that).

## Code-traced validation performed

- Re-read the final function bodies in `0009` and confirmed every business-logic branch (`DELIVERY_NOT_FOUND`, `DELIVERY_LOCKED`, `COURIER_NOT_FOUND`, `NOT_A_COURIER`, `INVALID_STATUS`, `ALREADY_BUSY`) is byte-identical to `0008`'s version except for the two documented changes (`security definer` addition, `IS DISTINCT FROM` hardening).
- Confirmed the grant statements at the end of `0009` are unchanged in effect from `0008` for the two fixed functions, and confirmed no new grant was added for `write_audit_log`/`recompute_courier_availability`.
- Confirmed `profiles.role` is `NOT NULL` in `supabase/schema.sql`'s `CREATE TABLE profiles` statement, validating the NULL-only-on-orphaned-profile analysis above.
- Confirmed `couriers_update_own`'s definition (`profile_id = auth.uid()`) and confirmed `courier_set_availability` never accepts a courier id as input, validating that its authorization is structurally independent of RLS.
- Confirmed via `grep` that no `ALTER DEFAULT PRIVILEGES` statement exists anywhere in `supabase/schema.sql` that could have implicitly granted `authenticated` execute rights on the two helpers, ruling out that as an alternate explanation.
- `npx tsc --noEmit` — clean (no client-side types changed by this fix; not expected to catch a database-side permission bug, run as a regression guard only).
- `npx expo-doctor` — 17/18 checks pass; the one failure (`expo` `54.0.35` installed vs `54.0.36` expected) is pre-existing environment drift, confirmed unrelated to this branch's `package.json` (identical to `main`), not touched by this fix.
- `npx expo export --platform web` — succeeds, bundles cleanly.

## Live testing still required

This fix has **not** been executed against a real Postgres/Supabase instance. Before trusting it in any shared environment:

1. Apply `0009_phase8_regression_fixes.sql` to a live project (SQL Editor or `supabase db push`).
2. As an admin: assign an unassigned (`requested`) delivery to a courier. Confirm success (no error banner), confirm a `courier_assigned` row appears in `delivery_events`, confirm a `delivery_assigned` row appears in `audit_log`, confirm the assigned courier's `couriers.availability_status` becomes `busy`.
3. As an admin: reassign that same delivery to a second courier, with a reason supplied. Confirm success, confirm a `courier_reassigned` event (not `courier_assigned`) with the reason text appended to its notes, confirm a `delivery_reassigned` audit_log row, confirm the *first* courier's availability reverts to `available` and the second courier's becomes `busy`.
4. As an admin: attempt to assign/reassign a `delivered` or `cancelled` delivery. Confirm `DELIVERY_LOCKED` is still returned (unchanged behavior).
5. As a non-admin (facility user or courier) authenticated session: call `admin_assign_courier_to_delivery` directly (e.g. via the REST RPC endpoint, not the UI). Confirm `NOT_AUTHORIZED`, not a silent success — this is the specific case the `IS DISTINCT FROM` hardening targets, though it will only meaningfully differ from the old behavior for an orphaned-profile session, which is hard to construct through the app's normal signup flow; a direct RPC call with a valid non-admin JWT should already have returned `NOT_AUTHORIZED` under both the old and new check, and is worth confirming stays that way.
6. As a courier with no active delivery: tap "Set Available" and "Go on Break" on the Profile screen. Confirm both succeed, confirm `courier_availability_changed` rows appear in `audit_log`.
7. As a courier with an active delivery: confirm "Set Available" still returns `ALREADY_BUSY` (unchanged behavior) and cannot be bypassed.
8. Confirm a courier cannot call `courier_set_availability` in any way that affects another courier's row (there is no parameter through which to attempt this, but worth a direct RPC-call check for completeness).

## Out of scope (not addressed by this fix)

Per instruction, only the confirmed permission-mismatch regression was fixed. The following, raised during the initial audit, remain untouched and unverified:

- `admin_get_operations_kpis()`'s `generate_series` trend query on an extreme custom date range (pre-existing known limitation, documented in `ROADMAP.md`).
- Whether any other Phase 8 RPC has a similar latent `SECURITY INVOKER`/helper-grant mismatch — a targeted search covered `write_audit_log`/`recompute_courier_availability` call sites specifically (the only two Phase 8 internal helpers with revoked grants); no other helper of this shape was found, but this was not an exhaustive re-audit of every RPC in the schema.
- The same NULL-unsafe `auth_role() <> 'admin'` comparison pattern appears in other, already-`SECURITY DEFINER` Phase 8 functions (`admin_resolve_exception`, `admin_cancel_delivery`, `admin_get_operations_kpis`, `admin_get_sla_overview`) where it was **not** newly introduced by this fix and was already present (and already un-backstopped by RLS, since those were already `SECURITY DEFINER` in `0008`). This is a pre-existing, lower-severity latent issue, not caused by this migration, and is left for a separate, deliberate pass rather than folded into this narrow fix.
- Steps I–T of the full regression test sequence (pickup/in-transit/proof/completion/tracking/exceptions/cancellation/audit log/SLA/export) were not part of this fix's validation and remain to be exercised.

## Phase History

Not updated by this report. Per instruction, `docs/PHASE_HISTORY.md` should only be updated once fixes are validated (i.e., after live testing above, not from this code-traced pass alone).
