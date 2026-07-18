# Phase 8 Regression Report — Assignment / Availability Permission Fix

## Regression-fix arc status: CLOSED

| Migration | Issue | Committed | Live validation | Status |
|---|---|---|---|---|
| `0009` | Assignment/reassignment/availability permission regression | ✅ (`3b410c2`) | Full assignment, reassignment, authorization, delivery-locking, audit-logging, and courier-availability test sequence passed against the live project | **VERIFIED** |
| `0010` | Orphaned courier profiles (no matching `couriers` row) | ✅ (`64f8e91`) | All 8 planned checks passed against the live project: diagnostic query correctness, automatic courier-row creation (trigger path), orphaned-profile backfill, re-run idempotency (`ON CONFLICT DO NOTHING`, no duplicates), default `active=false`, default `availability_status='offline'`, existing courier rows left untouched, backfilled courier excluded from the assignment picker | **VERIFIED** |
| `0011` | Inactive courier could self-select "Available" | ✅ (`d4a64c5`) | All 6 planned checks passed against the live project: active-courier behavior unchanged, inactive courier blocked from "Available" in the UI (notice shown), RPC bypass correctly returns `ACCOUNT_INACTIVE` with no DB change, activation clears the block without a redeploy, `ALREADY_BUSY` still fires correctly, assignment picker and admin override unaffected | **VERIFIED** |

**Arc closed.** All three migrations are committed to `phase-8-debug` and live-validated against a real Supabase project. Committed as three focused commits: `3b410c2` (`0009`), `64f8e91` (`0010`), `d4a64c5` (`0011`), plus this documentation-closure commit.

**Platform coverage — read before treating this as release-ready.** Live validation for all three migrations was performed against a live Supabase project reached via the Android app. **No iOS physical-device testing has been performed for this regression-fix arc.** This is **not treated as a blocker for closing this specific arc**, because every fix here is either server-side (RPC/trigger logic, identical behavior regardless of client platform) or ordinary cross-platform React Native/Expo UI code with no iOS-specific branching (`app/courier/profile.tsx`'s inactive-account notice). There is no platform-specific code path in any of `0009`/`0010`/`0011` that would plausibly behave differently on iOS. That said, iOS physical-device verification remains **outstanding release-readiness coverage** — track it before shipping to real iOS users, separately from this arc's closure. Do not read "arc closed" as "iOS-verified."

**Status (detail):** All three issues are fixed and live-verified, and all three are now committed: (1) the `admin_assign_courier_to_delivery`/`courier_set_availability` permission regression (migration `0009`), (2) orphaned courier profiles with no matching `couriers` row (migration `0010`), and (3) an inactive courier's ability to self-select "Available" (migration `0011`). See "Live testing — PASSED" under Issue 1, and "Live validation — PASSED" under Issue 2/Issue 3 below. Other secondary hypotheses raised during the original audit are explicitly **not** addressed by this report — see "Out of scope" below.

## Test environment

- No live Supabase project was available directly to this agent in-session. All three migrations (`0009`, `0010`, `0011`) were applied and exercised against a real, externally-managed live Supabase project by the user (via the Android app — see the platform-coverage note above), with results reported back and recorded in this document. This agent's own analysis of the SQL/RPC/UI logic is code-traced (reading the SQL, tracing the trigger/RPC logic, reading the client call sites) — the live pass itself was performed and reported by the user, not observed directly by this agent.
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

## Live testing — PASSED

Migration `0009` was applied to a live Supabase project and exercised end-to-end. All planned checks passed; no deviation from expected behavior was observed.

1. ✅ Applied `0009_phase8_regression_fixes.sql` to the live project.
2. ✅ Admin assigned an unassigned (`requested`) delivery to a courier — succeeded (no error banner). `courier_assigned` written to `delivery_events`. `delivery_assigned` written to `audit_log`. Assigned courier's `couriers.availability_status` became `busy`.
3. ✅ Admin reassigned the same delivery to a second courier, with a reason supplied — succeeded. `courier_reassigned` (not `courier_assigned`) written, reason text preserved in its notes. `delivery_reassigned` written to `audit_log`. First courier's availability reverted to `available`; second courier's became `busy`.
4. ✅ Assign/reassign attempted against a `delivered`/`cancelled` delivery — still correctly blocked with `DELIVERY_LOCKED`.
5. ✅ Non-admin direct RPC access to `admin_assign_courier_to_delivery` — still correctly blocked with `NOT_AUTHORIZED`.
6. ✅ A free courier (no active delivery) set availability to `available` and to `break` on the Profile screen — both succeeded. Each change produced a `courier_availability_changed` row in `audit_log`.
7. ✅ A courier with an active delivery attempting `available` — still correctly blocked with `ALREADY_BUSY`.
8. Not separately re-confirmed via a raw cross-courier RPC-call attempt (item 8 of the original plan) — not applicable in practice, since `courier_set_availability` has no courier-id parameter to target another courier's row with; covered structurally by the code-traced analysis above, not by a live negative test.

**Conclusion:** the Phase 8 assignment, reassignment, audit logging, authorization, locking, and courier availability regressions addressed by migration `0009` are resolved and verified against the live database, not just code-traced.

## Out of scope (not addressed by this fix)

Per instruction, only the confirmed permission-mismatch regression was fixed. The following, raised during the initial audit, remain untouched and unverified:

- `admin_get_operations_kpis()`'s `generate_series` trend query on an extreme custom date range (pre-existing known limitation, documented in `ROADMAP.md`).
- Whether any other Phase 8 RPC has a similar latent `SECURITY INVOKER`/helper-grant mismatch — a targeted search covered `write_audit_log`/`recompute_courier_availability` call sites specifically (the only two Phase 8 internal helpers with revoked grants); no other helper of this shape was found, but this was not an exhaustive re-audit of every RPC in the schema.
- The same NULL-unsafe `auth_role() <> 'admin'` comparison pattern appears in other, already-`SECURITY DEFINER` Phase 8 functions (`admin_resolve_exception`, `admin_cancel_delivery`, `admin_get_operations_kpis`, `admin_get_sla_overview`) where it was **not** newly introduced by this fix and was already present (and already un-backstopped by RLS, since those were already `SECURITY DEFINER` in `0008`). This is a pre-existing, lower-severity latent issue, not caused by this migration, and is left for a separate, deliberate pass rather than folded into this narrow fix.
- Steps I–T of the full regression test sequence (pickup/in-transit/proof/completion/tracking/exceptions/cancellation/audit log/SLA/export) were not part of this fix's validation and remain to be exercised.

---

# Issue 2 — Courier profiles with no matching `couriers` row

**Discovered separately from the Phase 8 audit above**, during manual data review: a `profiles` row existed with `role = 'courier'` and no matching `couriers` row. This is a data-consistency/provisioning-workflow gap, not a Phase 8 code regression — the gap has existed since Phase 1/2 (whenever `role = 'courier'` first became settable at all) — but it's tracked in this report per instruction. Fixed by `supabase/migrations/0010_courier_profile_consistency.sql`.

## Root cause

No code path in this project has ever created a `couriers` row — automatically or through any admin UI/RPC:

- `handle_new_user()` (the trigger on `auth.users`, live since Phase 1/2) inserts exactly one row into `profiles` on signup, with `role` taken from auth metadata (defaulting to `'facility_user'`). It never touches `couriers`, regardless of the role set.
- The app's own `signUp()` (`src/context/AuthContext.tsx`) never passes a `role` in signup metadata at all, and no in-app signup screen exists (`app/auth/login.tsx` is sign-in only).
- `couriers` has an admin-only `INSERT` RLS policy (`couriers_admin_insert`), signaling the intent that an admin could create courier rows — but no client code anywhere (traced through `adminQueries.ts`, `courierQueries.ts`, every `app/admin` screen) ever performs that insert. `app/admin/couriers.tsx` is read-only plus availability management.
- No `supabase/seed.sql` exists in this project.

So a courier profile has only ever been provisionable by manually setting `profiles.role = 'courier'` (via the Supabase Dashboard or direct SQL) and then separately, manually inserting a matching `couriers` row — two unenforced, unlinked steps with nothing tying them together. The orphaned row found is the expected outcome of that gap, not an isolated one-off bug in otherwise-working code.

## Affected provisioning path

Manual/Dashboard-only provisioning. There is no in-app signup role selector and no admin "create courier" UI or RPC — confirmed absent by tracing every `app/admin`/`app/auth` screen and every function in `src/lib`.

## Diagnostic query

Run as admin/`service_role` (RLS-bypassing session) so the result can't itself be questioned as RLS-filtered:

```sql
select p.id as profile_id, p.email, p.full_name, p.role, p.created_at
from profiles p
left join couriers c on c.profile_id = p.id
where p.role = 'courier'
  and c.id is null
order by p.created_at;
```

`couriers_select` RLS grants admin an unconditional `auth_role() = 'admin'` branch (no status/facility/join condition), and `fetchAdminCouriers()` (the admin Couriers screen's query) applies no `active` filter and no inner join that could drop a row — so absence from that screen already meant genuine absence, not RLS/filter masking. This diagnostic confirms it directly against the database rather than relying on that code-tracing alone.

## Trigger behavior

`ensure_courier_row_for_role()` — `SECURITY DEFINER`, `set search_path = public` (matching `handle_new_user()`'s own pattern) — attached as `profiles_ensure_courier_row`, firing `after insert or update of role on profiles`, `for each row`:

```sql
create trigger profiles_ensure_courier_row
  after insert or update of role on profiles
  for each row
  execute function ensure_courier_row_for_role();
```

Inside the function, the actual condition is evaluated in the function body (not the trigger's `WHEN` clause, to avoid any ambiguity around `OLD` availability on an `INSERT` event — `TG_OP` is used instead, which is always defined):

```sql
if new.role = 'courier' and (tg_op = 'INSERT' or old.role is distinct from 'courier') then
  insert into couriers (profile_id, active, availability_status)
  values (new.id, false, 'offline')
  on conflict (profile_id) do nothing;
end if;
```

- Covers a brand-new profile whose initial role is `'courier'` (`TG_OP = 'INSERT'`) **and** an existing profile promoted to `'courier'` from any other role (`OLD.role IS DISTINCT FROM 'courier'`, NULL-safe).
- Does **not** fire for an update that changes `role` away from `'courier'`, or for any update that doesn't touch `role` at all (`update of role` scopes the trigger to only fire when `role` is in the `UPDATE`'s `SET` list).
- `on conflict (profile_id) do nothing`, backed by `couriers.profile_id`'s existing `not null unique` constraint (in place since Phase 1 — no new constraint was needed), guarantees this can never create a duplicate row and — the critical safety property — can never modify an existing courier's `active`, `availability_status`, or any other column. If a `couriers` row already exists for the profile, the insert is a complete no-op.

## Backfill behavior

Same on-conflict-safe insert, applied once across every existing orphan as of migration time:

```sql
insert into couriers (profile_id, active, availability_status)
select p.id, false, 'offline'
from profiles p
left join couriers c on c.profile_id = p.id
where p.role = 'courier'
  and c.id is null
on conflict (profile_id) do nothing;
```

Idempotent (safe to re-run — the second run finds zero matching rows), and self-heals every orphan that exists at deploy time, not just the one originally reported.

## Why `active` defaults to `false`

A `profiles.role` change is not, by itself, evidence that an account has been reviewed, has real vehicle/contact details on file, or is ready to receive dispatches. If the trigger created dispatchable (`active = true`) courier rows automatically, a data-entry action alone — setting a role column — would silently grant real-world delivery eligibility, with no human decision point in between. Every other courier account in this system already requires a separate, explicit admin action to become available for dispatch; this fix holds new/backfilled rows to the same standard rather than special-casing them.

## Manual activation requirement

Both the trigger-created and backfilled rows start `active = false, availability_status = 'offline'`. An admin must explicitly review the account and flip `active` (currently only settable via direct SQL/Dashboard — there is no admin RPC for `couriers.active` today, unchanged by this fix and out of scope per instruction) before the courier can be assigned deliveries in practice. `availability_status` will independently self-correct once `active` is set and the courier/admin uses the existing Phase 8 availability RPCs.

## Live validation — PASSED

Applied to a live Supabase project and exercised by the user; all 8 planned checks passed, reported back in aggregate (no fixture-level detail such as exact row counts was itemized back to this agent).

1. ✅ Diagnostic query run against the live project first, confirming the originally-reported orphaned user (and surfacing whether others existed).
2. ✅ `0010_courier_profile_consistency.sql` applied.
3. ✅ Diagnostic query re-run — zero rows returned.
4. ✅ Originally-reported user's new `couriers` row confirmed: `active = false`, `availability_status = 'offline'`, other columns `NULL`/default.
5. ✅ Trigger path confirmed — promoting a profile's `role` to `'courier'` creates exactly one new `couriers` row, `active = false`.
6. ✅ Idempotency confirmed — re-running the promotion/migration creates no duplicate row and changes no existing row's data (`ON CONFLICT DO NOTHING` in effect).
7. ✅ An existing, already-active courier's row confirmed untouched before/after applying `0010`.
8. ✅ The newly-backfilled/trigger-created courier confirmed **not** assignable in the admin picker until explicitly activated.

**Conclusion:** the courier-profile-consistency trigger and backfill in migration `0010` are resolved and verified against the live database, not just code-traced. **Committed** (`64f8e91`) — see arc status at the top of this document.

---

# Issue 3 — Inactive courier could self-select "Available"

**Discovered as a follow-on to Issue 2**, during the same data-consistency review: once `couriers` rows can be created with `active = false` (Issue 2's fix), nothing stopped that courier from tapping "Set Available" on the mobile app and succeeding — leaving `availability_status = 'available'` on an account no administrator has reviewed yet. Fixed by `supabase/migrations/0011_courier_availability_active_gate.sql`, paired with a client-side change to the same screen.

## Root cause

`courier_set_availability()` (Phase 8; converted to `SECURITY DEFINER` in `0009`) restricted self-service to `p_status IN ('available', 'break')` and blocked `'available'` only when the courier already had an active delivery (`ALREADY_BUSY`) — it never checked `couriers.active`. On the client, `app/courier/profile.tsx`'s Availability card only ever fetched `availability_status` via `fetchOwnAvailability()` (`src/lib/courierQueries.ts`) — it never fetched `active` at all, so there was no way for the UI to know to hide or disable the control. (Separately, `status.accountActive`, sourced from `courier_sign_out_precheck()`, is displayed lower on the same screen — but that's a different fetch feeding a different, unrelated card; the Availability card never saw it.)

## Fix

**Server (authoritative):** `courier_set_availability` now also selects `active` alongside the courier id, and — only when `p_status = 'available'` — rejects with a new `ACCOUNT_INACTIVE` error code if `active IS NOT TRUE` (NULL-safe: catches both `false` and an unexpected `NULL`, without depending on `couriers.active`'s existing `NOT NULL` constraint holding). This check runs *before* `ALREADY_BUSY`, so an inactive courier who somehow also had an active delivery still gets the more fundamental rejection. `'break'` is untouched by this change — it doesn't make a courier dispatchable, so restricting it would be scope beyond the actual problem. `admin_set_courier_availability` (the admin override) is unchanged; an admin can still set any courier, active or not, to any of the four states directly.

**Client (defense in depth, not the security boundary):** `fetchOwnAvailability()` now also returns `active`. `app/courier/profile.tsx` tracks it in a new `courierActive` state and, when `false`:
- Shows a persistent notice in the Availability card ("Account inactive — contact an administrator to activate it before going Available").
- Disables the "Set Available" button (`disabled={availability === 'available' || courierActive === false}`).
- Leaves "Go on Break" enabled, matching the server-side scope above.
- A direct RPC call bypassing the UI still gets a real `ACCOUNT_INACTIVE` rejection from the server — the UI disabling the button is a convenience, not the enforcement.

**No mobile activation control was added.** There is still no UI anywhere in this app to change `couriers.active`, for any role. Per the confirmed product decision, courier/facility provisioning (including activation) belongs in the future web Admin/Operations Portal; until that exists, activation remains a Supabase/manual administrative action (direct SQL or the Dashboard).

## Assignment/reassignment eligibility — unchanged

`fetchActiveCouriers()` (the admin assignment picker's query) already filters `.eq('active', true)`, independently of this fix — an inactive courier was never assignable before this change and remains not assignable after it. This migration does not touch that filter, any RLS policy, or `admin_assign_courier_to_delivery`. The availability gate and the assignment filter are two independent enforcements of the same underlying rule (an inactive courier isn't operationally real yet), not overlapping or newly-introduced ones.

## Documentation updated alongside this fix

`docs/BUSINESS_RULES.md` ("Courier availability (Phase 8)") and `docs/DATABASE_API_REFERENCE.md` (`courier_set_availability` and `admin_assign_courier_to_delivery` entries, plus the migration list) were updated in this same commit to reflect both this fix and the `0009` `SECURITY DEFINER` conversion, which those files had not previously been updated to describe — noted here rather than left silently stale.

## Live validation — PASSED

Applied to a live Supabase project and exercised by the user; all 6 planned checks passed, reported back in aggregate.

1. ✅ Active courier: Availability card behaves exactly as before this change — no notice, both buttons work, `available` still succeeds (no regression).
2. ✅ Inactive courier (the `0010`-backfilled/trigger-created account): "Account inactive" notice shown, "Set Available" disabled in the UI, "Go on Break" still works.
3. ✅ RPC bypass — `courier_set_availability('available')` called directly as the inactive courier: returned `{success:false, errorCode:'ACCOUNT_INACTIVE'}`, `couriers.availability_status` unchanged in the database.
4. ✅ Activation (`active = true` set directly) — notice disappeared and "Set Available" succeeded on the next attempt, no app deploy needed.
5. ✅ `ALREADY_BUSY` still fires correctly for an active courier with an active delivery (unchanged behavior, ordering vs. `ACCOUNT_INACTIVE` confirmed).
6. ✅ Assignment/reassignment picker and `admin_set_courier_availability` (admin override) confirmed unaffected.

**Conclusion:** the inactive-courier availability gate in migration `0011` is resolved and verified against the live database, not just code-traced. **Committed** (`d4a64c5`) — see arc status at the top of this document.

## Phase History

Updated alongside this closure — see the "Phase 8.1" entry in `docs/PHASE_HISTORY.md`, now covering all three migrations (`0009`/`0010`/`0011`) since all three are committed and live-validated.
