# Database & API/RPC Reference — Roots Medical Courier

**Version:** 1.5 (Phase 8 adds operations/administration schema and RPCs — below). Source of truth for schema is `supabase/schema.sql`; this document summarizes and explains it.

## Tables

| Table | Purpose |
|---|---|
| `profiles` | One row per `auth.users` row. `role` (`facility_user`/`courier`/`admin`), `facility_id` (nullable, facility users only). Auto-created by the `handle_new_user()` trigger on signup. |
| `facilities` | Healthcare facilities that request deliveries. |
| `couriers` | One row per courier, linked to `profiles` via `profile_id`. `active` = account enabled (not live presence). **Phase 8:** `availability_status` (`available`/`busy`/`offline`/`break`) — dispatch-facing status, independent of `active`; `busy` is computed, never set directly (see `BUSINESS_RULES.md`). |
| `deliveries` | The core delivery record — pickup/dropoff details, `item_type`, `urgency`, `status`, timestamps, and (Phase 6) proof-verification metadata: `courier_confirmed`, `recipient_name`, `delivery_notes`, `proof_verified_at`, `proof_verified_by`. **Phase 8:** `cancellation_reason`, `cancelled_by`, `cancelled_at`. |
| `delivery_events` | Append-only chain-of-custody log, one row per assignment/transition/proof action. **Phase 8** adds `exception_reported`/`exception_resolved`/`cancelled` event types (the latter two labels already existed; `cancelled` is now actually written). |
| `proof_files` | **Live as of Phase 6.** One row per uploaded photo/signature: `file_type`, `storage_path` (unique), `mime_type`, `file_size_bytes`, `captured_at`, and (Phase 6.1) `width`, `height`, `orientation`, `image_hash`, `archived`, `archived_at`. At most one `signature` row per delivery (partial unique index); at most 10 `photo` rows per delivery (`proof_files_photo_limit` trigger, Phase 6.1). |
| `exceptions` | **Live as of Phase 8** (previously schema-only, unused). One row per reported exception: `type`/`description` (legacy free-text, still written), `exception_type` (structured enum), `photo_storage_path` (nullable), `delivery_status_at_time` (snapshot used to resume correctly), `latitude`/`longitude` (GPS placeholder — reserved for a future location phase, never populated by any current UI), `resolved`/`resolved_at`. |
| `invoices` | Schema exists; unused by the app so far. |
| `delivery_tracking_links` | **Live as of Phase 7.** One row per issued customer tracking link: `token_hash` (SHA-256 of the raw token — the raw token itself is never stored), `revoked`/`revoked_at`/`revoked_by`, `expires_at` (30 days from issuance), `created_by`, `last_accessed_at`, `access_count`. At most one non-revoked row per delivery (partial unique index). |
| `customer_tracking_access_attempts` | **Live as of Phase 7.1.** Privacy-conscious abuse-protection log for the tracking endpoint: `ip_fingerprint` (HMAC of the IP, never the raw IP), `token_hash` (nullable), `outcome`, `user_agent_fingerprint`, `response_time_ms`. RLS enabled with **zero policies** — no role has direct table access; every read/write goes through a `SECURITY DEFINER` function. |
| `audit_log` | **Live as of Phase 8.** General-purpose administrative audit trail — distinct from `delivery_events` (delivery-specific, visible to any party on that delivery). `occurred_at`, `actor_profile_id`, `actor_role`, `action`, `entity_type`, `entity_id`, `old_value`/`new_value` (jsonb). Admin-only `SELECT`; every write goes through `write_audit_log()` (`SECURITY DEFINER`) — no insert/update/delete policy exists for any role. Recording starts from Phase 8 onward; not retroactively populated. |
| `sla_rules` | **Live as of Phase 8.** One row per `delivery_urgency` tier: `assignment_minutes`, `pickup_minutes`, `transit_minutes`, `delivery_minutes` thresholds. Seeded with defaults (standard/priority/stat); admin-only `SELECT`, no insert/update/delete RPC yet — edit via direct SQL Editor access if thresholds need to change. |

### Enums

`profile_role`, `delivery_status`, `delivery_urgency`, `delivery_item_type`, `proof_file_type`, `invoice_status` — see `supabase/schema.sql` for exact values. Phase 6 reuses the existing `photo`/`signature` values of `proof_file_type` rather than adding new ones.

**Phase 8 adds:** `exception_type` (`recipient_unavailable`/`incorrect_address`/`facility_closed`/`access_denied`/`vehicle_issue`/`package_damaged`/`weather_delay`/`traffic_delay`/`customer_refusal`/`other`) and `courier_availability_status` (`available`/`busy`/`offline`/`break`).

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
- **Phase 6 change:** no longer accepts `p_next_status = 'delivered'`. The allowed set is now only `assigned→en_route_to_pickup`, `en_route_to_pickup→picked_up`, `picked_up→en_route_to_dropoff`. See `courier_verify_proof_and_mark_delivered` below for the (now sole) path to `delivered`.

### `courier_create_proof_upload(p_delivery_id uuid, p_proof_type proof_file_type, p_mime_type text, p_file_size_bytes bigint)` — Phase 6
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY INVOKER` — the caller only needs to `SELECT` their own assigned delivery, which `deliveries_select` already permits.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_DELIVERY_STATUS'|'INVALID_FILE_TYPE'|'FILE_TOO_LARGE'|null, storagePath: string | null }`.
- Only issues a path when `p_proof_type` is `photo`/`signature`, `p_mime_type` is `image/jpeg`/`image/png`, and `p_file_size_bytes` is between 1 byte and 10MB. Only valid when the delivery's current status is `en_route_to_dropoff`.
- Does not touch Storage or the database — see `ARCHITECTURE.md`'s "Upload flow" for why this is a separate step from `finalize`.

### `courier_finalize_proof_upload(p_delivery_id uuid, p_proof_type proof_file_type, p_storage_path text, p_mime_type text, p_file_size_bytes bigint, p_width integer default null, p_height integer default null, p_image_hash text default null, p_stroke_count integer default null, p_path_length double precision default null, p_bbox_width double precision default null, p_bbox_height double precision default null)` — Phase 6, extended Phase 6.1
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY INVOKER` — relies on the existing `proof_files_insert` RLS policy (already permits the assigned courier).
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_DELIVERY_STATUS'|'PROOF_PATH_MISMATCH'|'UPLOAD_NOT_FOUND'|'INVALID_FILE_TYPE'|'FILE_TOO_LARGE'|'INVALID_METADATA'|'PHOTO_LIMIT_REACHED'|'SIGNATURE_TOO_SMALL'|null, proof: DeliveryProofFile | null }`.
- Re-validates everything `create` did, plus: the storage path's prefix matches `{deliveryId}/{proofType}/` (`PROOF_PATH_MISMATCH` otherwise — prevents attaching one delivery's file to another), and the object actually exists in `storage.objects` (`UPLOAD_NOT_FOUND` otherwise — a path that was never uploaded to is rejected, not trusted).
- **Phase 6.1 — photo metadata:** `p_width`/`p_height`/`p_image_hash` are optional, bounds/format-validated (`INVALID_METADATA` if malformed), and stored as-is — not independently re-derived (Postgres has no image-decoding capability). `orientation` is computed server-side from `p_width`/`p_height` and is never accepted as a direct parameter.
- **Phase 6.1 — photo limit:** for `p_proof_type = 'photo'`, rejects with `PHOTO_LIMIT_REACHED` once the delivery already has 10 photo rows (also backed by the `proof_files_photo_limit` trigger).
- **Phase 6.1 — signature quality:** for `p_proof_type = 'signature'`, `p_stroke_count`/`p_path_length`/`p_bbox_width`/`p_bbox_height` are **required** (a call omitting any of them is rejected, fail closed) and must clear minimum thresholds (≥1 stroke, ≥60px total path length, ≥40px bounding-box diagonal) — `SIGNATURE_TOO_SMALL` otherwise. Still deletes any prior signature row for the same delivery first (supersede, don't accumulate — backed by the `proof_files_one_signature_per_delivery` partial unique index).
- Writes the `proof_files` row and a `delivery_events` row (`delivery_photo_uploaded` or `recipient_signature_captured`) in one transaction.

### `courier_remove_proof_photo(p_delivery_id uuid, p_proof_id uuid)` — Phase 6.1
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY DEFINER` — couriers have no direct `DELETE` grant on `proof_files` (no RLS policy permits it).
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_DELIVERY_STATUS'|'PROOF_NOT_FOUND'|null }`.
- Only removes a row where `file_type = 'photo'` (never `signature` — replace via a new `courier_finalize_proof_upload` call instead), and only while the delivery is still `en_route_to_dropoff` (i.e. before `courier_verify_proof_and_mark_delivered` has succeeded). `DELIVERY_LOCKED`/`INVALID_DELIVERY_STATUS` reject any attempt after that point — no delete path exists once a delivery is verified.
- Hard-deletes the `proof_files` row; the underlying Storage object is left in place (same orphaned-object tradeoff already documented for retakes — see `ARCHITECTURE.md`). Writes a `delivery_events` row (`delivery_photo_removed`).

### `courier_get_delivery_proof_status(p_delivery_id uuid)` — Phase 6
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY INVOKER`, `stable`.
- **Returns:** `jsonb` or SQL `null`. Returns `null` (not a structured error) if the delivery doesn't exist or isn't the caller's — same "not found and not yours are indistinguishable" convention as `courier_get_assigned_deliveries`. Otherwise: `{ deliveryId, photoCount: number, hasSignature: boolean, courierConfirmed: boolean, canMarkDelivered: boolean, recipientName: string | null, deliveryNotes: string | null }`.
- `canMarkDelivered` = `photoCount >= 1 AND hasSignature AND status = 'en_route_to_dropoff'` — note this does **not** factor in `courierConfirmed`, since confirmation is supplied fresh at the moment of `courier_verify_proof_and_mark_delivered`, not persisted beforehand (see `BUSINESS_RULES.md`).

### `courier_verify_proof_and_mark_delivered(p_delivery_id uuid, p_courier_confirmed boolean, p_recipient_name text default null, p_delivery_notes text default null)` — Phase 6, extended Phase 6.1
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY DEFINER` — necessary, same reason as `courier_update_delivery_status`: this writes `deliveries.status`, which couriers have no direct grant on.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_DELIVERY_STATUS'|'PHOTO_REQUIRED'|'SIGNATURE_REQUIRED'|'COURIER_CONFIRMATION_REQUIRED'|'PROOF_INTEGRITY_FAILED'|null, delivery: <same shape as courier_get_assigned_deliveries> | null }`.
- The **only** remaining path to `status = 'delivered'`. Locks the row, requires current status `en_route_to_dropoff`, requires ≥1 photo and exactly the current signature and `p_courier_confirmed = true`.
- **Phase 6.1 — storage integrity re-check:** immediately before writing, re-validates every non-archived `proof_files` row for this delivery against `storage.objects` — the object must exist, its path must belong to this delivery, and (where both sides have the data) its recorded MIME type and size must match what Storage reports. Any mismatch returns `PROOF_INTEGRITY_FAILED` and the delivery is **not** marked delivered (fails closed).
- Then atomically updates `deliveries` (status, `delivered_at`, `courier_confirmed`, `recipient_name`, `delivery_notes`, `proof_verified_at`, `proof_verified_by`) and writes two `delivery_events` rows (`proof_of_delivery_verified`, `delivered`).
- A repeated call after success returns `DELIVERY_LOCKED` — safe to retry, never double-processes.

### `admin_assign_courier_to_delivery(p_delivery_id uuid, p_courier_id uuid, p_reason text default null)` — extended Phase 8
- **Auth:** explicit `auth_role() is distinct from 'admin'` check inside the function (NULL-safe, hardened in `0009` — see the Phase 8 regression report).
- **Privilege:** `SECURITY DEFINER` (changed from `SECURITY INVOKER` in `0009`) — its nested calls to `write_audit_log()`/`recompute_courier_availability()` (both internal, zero-grant helpers) require it; an admin already had the equivalent direct `UPDATE`/`INSERT` rights via RLS before this change, so this is not a privilege expansion for the admin caller, only a fix to make the function's own internal calls succeed. See `docs/PHASE_8_REGRESSION_REPORT.md` for the full root cause.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'COURIER_NOT_FOUND'|null, delivery: <raw deliveries row via to_jsonb> | null }`.
- Distinguishes a fresh assignment from a reassignment (previous `assigned_courier_id` was non-null and different) and records the corresponding `event_type` (`courier_assigned` vs. `courier_reassigned`).
- Replaces the pre-Phase-5 pattern of two separate client calls (`update` then `insert`), which could leave an assignment with no audit event if the second call failed.
- **Phase 8 change:** the Phase 5 2-argument signature was explicitly `DROP FUNCTION`ed before this 3-argument replacement was created (the same overload trap fixed in Phase 6.1 for `courier_finalize_proof_upload` — `create or replace function` with a changed parameter list creates a new overload, not a replacement, unless the old one is dropped first). Now also writes to `audit_log` (`delivery_assigned`/`delivery_reassigned`) and calls `recompute_courier_availability()` for both the previous and new courier.

### `courier_report_exception(p_delivery_id uuid, p_exception_type exception_type, p_notes text, p_photo_storage_path text default null, p_photo_mime_type text default null, p_photo_file_size_bytes bigint default null)` — Phase 8
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY DEFINER` — sets `deliveries.status = 'exception'`, which couriers have no direct `UPDATE` grant for.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'ALREADY_EXCEPTION'|'NOTES_REQUIRED'|'NOTES_TOO_SHORT'|'PROOF_PATH_MISMATCH'|'UPLOAD_NOT_FOUND'|null, exceptionId: string | null }`.
- Requires non-empty `p_notes`; `p_exception_type = 'other'` additionally requires ≥10 characters (`NOTES_TOO_SHORT` otherwise). If a photo path is supplied, re-validates its prefix and that the object actually exists in Storage — same discipline as `courier_finalize_proof_upload`.
- Snapshots the delivery's current status into `exceptions.delivery_status_at_time` before overwriting it — this is what lets `admin_resolve_exception` resume the delivery at the right stage later.
- Writes the `exceptions` row, updates `deliveries.status`, writes a `delivery_events` row (`exception_reported`), writes an `audit_log` row, and calls `recompute_courier_availability()`.

### `courier_create_exception_photo_upload(p_delivery_id uuid, p_mime_type text, p_file_size_bytes bigint)` — Phase 8
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id`.
- **Privilege:** `SECURITY INVOKER` — the caller only needs to `SELECT` their own assigned delivery.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|'INVALID_FILE_TYPE'|'FILE_TOO_LARGE'|null, storagePath: string | null }`.
- Mirrors `courier_create_proof_upload`, targeting the separate `delivery-exception-photos` bucket. Unlike proof uploads, valid at **any** active delivery stage, not only `en_route_to_dropoff` — an exception can happen while heading to pickup just as easily as at drop-off.

### `admin_resolve_exception(p_exception_id uuid, p_resume_status delivery_status)` — Phase 8
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER` — writes `deliveries.status`.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'INVALID_RESUME_STATUS'|'EXCEPTION_NOT_FOUND'|'DELIVERY_NOT_IN_EXCEPTION'|null }`.
- `p_resume_status` must be one of `assigned`/`en_route_to_pickup`/`picked_up`/`en_route_to_dropoff` — never `delivered` (that still requires the full proof-of-delivery flow) and never `requested`/`exception` itself. The admin UI defaults this to the exception's own `delivery_status_at_time` snapshot.
- The only way (besides cancellation) a delivery leaves `exception` status. Marks the `exceptions` row resolved, updates `deliveries.status`, writes a `delivery_events` row (`exception_resolved`), writes an `audit_log` row, and calls `recompute_courier_availability()`.

### `admin_cancel_delivery(p_delivery_id uuid, p_reason text)` — Phase 8
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER` — writes `deliveries.status`/`cancellation_reason`/`cancelled_by`/`cancelled_at`.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'REASON_REQUIRED'|'DELIVERY_NOT_FOUND'|'DELIVERY_LOCKED'|null, delivery: <raw deliveries row via to_jsonb> | null }`.
- `p_reason` is required (`REASON_REQUIRED` if blank). Blocked once a delivery is already `delivered` or `cancelled` (`DELIVERY_LOCKED`) — cancellation is a terminal state; no RPC exists to move a delivery back out of it.
- Writes a `delivery_events` row (`cancelled`), an `audit_log` row, and calls `recompute_courier_availability()` for the delivery's (former) assigned courier.

### `courier_set_availability(p_status courier_availability_status)` — Phase 8
- **Auth:** resolves caller via `auth.uid()` → `couriers.profile_id` — the target row is derived solely from this lookup, never a client-supplied courier id, so this function can only ever act on the caller's own row.
- **Privilege:** `SECURITY DEFINER` (changed from `SECURITY INVOKER` in `0009`) — its nested call to `write_audit_log()` (an internal, zero-grant helper) requires it; the RLS `couriers_update_own` policy previously provided an equivalent, now-redundant backstop. See `docs/PHASE_8_REGRESSION_REPORT.md` for the full root cause.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_A_COURIER'|'INVALID_STATUS'|'ALREADY_BUSY'|'ACCOUNT_INACTIVE'|null, status: courier_availability_status | null }`.
- Self-service, restricted server-side to `p_status IN ('available', 'break')` only — a courier can never set `busy` (computed) or `offline` (admin-only this phase, see below) through this function.
- **`0011`: only an administratively active courier (`couriers.active = true`) may set themselves `available`** — rejected with `ACCOUNT_INACTIVE` otherwise (checked via the NULL-safe `v_active IS NOT TRUE`, before `ALREADY_BUSY`). `break` is unaffected by this check — it doesn't make a courier dispatchable. This is the server-authoritative version of the same rule the mobile Profile screen enforces client-side (disabling "Set Available" and showing an "Account inactive" notice) — the RPC rejects the write even if a client bypasses the UI. Setting `available` while an active delivery is assigned is separately rejected (`ALREADY_BUSY`).
- Writes an `audit_log` row (`courier_availability_changed`).
- Courier activation (`couriers.active`) has no RPC and no mobile UI — it remains a Supabase/manual administrative action (direct SQL/Dashboard) until the web Admin/Operations Portal exists; see `ROADMAP.md`.

### `admin_set_courier_availability(p_courier_id uuid, p_status courier_availability_status)` — Phase 8
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER` — dispatch override; needs to write any courier's row, not just the caller's own.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'COURIER_NOT_FOUND'|null, status: courier_availability_status | null }`.
- Unlike `courier_set_availability`, accepts any of the four states — this is the only way a courier is ever moved to `offline`, and the only way an admin manually overrides `busy`.
- Writes an `audit_log` row (`courier_availability_changed`, with old and new value).

### `recompute_courier_availability(p_courier_id uuid)` — Phase 8, internal helper
- **Privilege:** `SECURITY DEFINER`, revoked from `public`/`anon`/`authenticated` — not directly callable by any client, only from inside other Phase 8 RPCs.
- Recomputes whether a courier should be `busy` based on whether they currently have any delivery in an active (non-terminal, non-`requested`) status. Never touches `offline` — only toggles between `busy` and `available`. Called after every RPC that changes which deliveries are assigned/active for a courier (assign/reassign, report/resolve exception, cancel).

### `log_user_login()` — Phase 8
- **Auth:** resolves the actor entirely from `auth.uid()` — cannot log a login on another user's behalf.
- **Privilege:** `SECURITY DEFINER` — `audit_log` has no direct insert policy for any role.
- **Returns:** `void`. Called client-side once per successful sign-in (`AuthContext.signIn`), best-effort — a failure here never blocks or fails the sign-in itself.

### `admin_get_operations_kpis(p_since timestamptz default now() - interval '30 days', p_until timestamptz default now())` — Phase 8
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER`.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|null, kpis: OperationsKpis | null }`. `OperationsKpis` includes: total/completed/cancelled/exception counts and percentages, avg delivery/pickup-delay minutes, on-time count/percentage (against `sla_rules`), current-snapshot courier availability counts (available/busy/offline/break) and utilization percentage, top facilities by volume, deliveries per courier, exceptions by type, deliveries by hour, and a daily completed-vs-cancelled trend (`generate_series` over the requested window).
- A single, centralized reporting RPC — the intended landing spot for any future BI/reporting integration, rather than scattering aggregate queries across dashboard/export screens. Powers the admin dashboard's KPI cards and charts, and every CSV/PDF export's underlying data.

### `admin_get_sla_overview()` — Phase 8
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER`.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|null, deliveries: SlaOverviewRow[] | null }`. Each row: `deliveryId`, `status`, `urgency`, `elapsedMinutes`, `thresholdMinutes`, `slaStatus` (`green`/`yellow`/`red`).
- Only evaluates active (non-terminal) deliveries — a completed/cancelled delivery has no ongoing SLA to monitor. `yellow` = past 80% of the urgency tier's `delivery_minutes` threshold; `red` = past it entirely. Powers the SLA pill on the admin dashboard, deliveries list, and delivery detail screen.

### `create_delivery_tracking_link(p_delivery_id uuid)` — Phase 7
- **Auth:** explicit `auth_role() = 'admin' OR (facility_user AND own facility)` check inside the function.
- **Privilege:** `SECURITY INVOKER` — relies on the `delivery_tracking_links_insert` RLS policy; no privilege escalation, since admin/facility already have the underlying rights this grants.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'DELIVERY_NOT_FOUND'|'ACTIVE_LINK_EXISTS'|null, token: string | null, expiresAt: string | null }`.
- Generates a 256-bit random token (`gen_random_bytes(32)`, pgcrypto), stores only its SHA-256 hash, and returns the **raw token exactly once** — it is not recoverable after this call returns. Rejects with `ACTIVE_LINK_EXISTS` if the delivery already has a non-revoked link, rather than returning that link's (unrecoverable) token — see `regenerate_delivery_tracking_link` for the "I need a working link" path in that case.
- Writes a `delivery_events` row (`tracking_link_created`) — the raw token is never included in the event or its notes.

### `revoke_delivery_tracking_link(p_delivery_id uuid)` — Phase 7
- **Auth:** same explicit admin/facility-own-facility check.
- **Privilege:** `SECURITY INVOKER` — relies on the `delivery_tracking_links_update` policy.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'DELIVERY_NOT_FOUND'|'NO_ACTIVE_LINK'|null }`.
- Marks the current active link `revoked = true` (irreversible — no "unrevoke"). Writes a `delivery_events` row (`tracking_link_revoked`).

### `regenerate_delivery_tracking_link(p_delivery_id uuid)` — Phase 7
- **Auth/Privilege:** same as `create_delivery_tracking_link`.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|'DELIVERY_NOT_FOUND'|null, token: string | null, expiresAt: string | null }`.
- Atomically revokes any current active link and issues a new one in the same transaction — no window where a delivery has zero or two active links. Writes a `delivery_events` row (`tracking_link_regenerated`).

### `customer_get_delivery_tracking(p_token text)` — Phase 7, **superseded and revoked as of Phase 7.1**
- **No longer callable by any client.** `revoke execute ... from anon` and `revoke execute ... from authenticated` (Phase 7.1). Left installed for reference only — every field/behavior described in Phase 7 is preserved, just moved into `customer_get_delivery_tracking_internal` below, reachable only through the `customer-tracking` Edge Function.

### `customer_get_delivery_tracking_internal(p_token text, p_ip_fingerprint text, p_user_agent_fingerprint text default null)` — Phase 7.1, the sole path to a tracking lookup
- **Auth:** the token itself, hashed and matched against `delivery_tracking_links.token_hash`, is the entire authorization credential for the *lookup*. Rate-limit decisions are additionally keyed on `p_ip_fingerprint` (an HMAC of the caller's IP, computed by the Edge Function — never a raw IP or delivery/facility ID).
- **Privilege:** `SECURITY DEFINER`, callable only by `service_role` (`revoke ... from public/anon/authenticated`, `grant execute ... to service_role`) — i.e. only from inside the `customer-tracking` Edge Function, never directly from a browser/app.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'INVALID_TOKEN'|'REVOKED'|'EXPIRED'|'RATE_LIMITED'|'LOCKED'|null, tracking: CustomerDeliveryTracking | null, retryAfterSeconds: number | null }`. `retryAfterSeconds` is only non-null for `RATE_LIMITED`/`LOCKED`. The `CustomerDeliveryTracking` shape is unchanged from Phase 7 (see `src/lib/customerTrackingQueries.ts`).
- **Concurrency:** takes `pg_advisory_xact_lock(hashtextextended(p_ip_fingerprint, 0))` before reading any rate-limit counters, serializing concurrent requests from the same IP fingerprint for the duration of the call — closes the TOCTOU race where two simultaneous requests could both read a count just under a limit and both proceed.
- **Rate-limit gate, checked before any token lookup:** lockout (7+ failed attempts/10min or 10+/30min for this IP fingerprint) → `LOCKED`; escalating cooldown (4-6 failed attempts/10min) → `RATE_LIMITED` with a 2s/4s/8s `retryAfterSeconds`; IP volume (20/5min or 100/hour) → `RATE_LIMITED`, 60s; token volume (30/5min for this specific token) → `RATE_LIMITED`, 60s. See `customer_tracking_rate_limit_config()` for the single source of these thresholds and `BUSINESS_RULES.md` for the full reasoning.
- **Every call — allowed, blocked, successful, or failed — is logged** via `log_customer_tracking_attempt()`, the only insert path into `customer_tracking_access_attempts`.
- Once past the gate: identical lookup/response-shaping logic to the superseded Phase 7 function (deliveryReference derived from the tracking link's own id, filtered timeline, courier first name only, etc.) — see `SECURITY_GUIDE.md` for the full customer-visible/excluded field list.

### `customer_tracking_rate_limit_config()` — Phase 7.1
- **Privilege:** `SECURITY INVOKER`, `immutable`, `language sql` — a pure lookup, no table access.
- **Returns:** `jsonb` with every rate-limit threshold used by `customer_get_delivery_tracking_internal` (window sizes, thresholds, lockout tier durations). The single source of truth for these numbers — nothing is hard-coded elsewhere. See `BUSINESS_RULES.md` for the current values and their rationale.

### `log_customer_tracking_attempt(...)` — Phase 7.1
- **Privilege:** `SECURITY DEFINER`, callable only by `service_role`. The only function permitted to `INSERT` into `customer_tracking_access_attempts` — not even `customer_get_delivery_tracking_internal`'s own caller (the Edge Function) can insert directly, since the table has no policies at all.

### `admin_get_tracking_abuse_summary(p_since timestamptz default now() - interval '24 hours')` — Phase 7.1
- **Auth:** explicit `auth_role() = 'admin'` check.
- **Privilege:** `SECURITY DEFINER` — required, since `customer_tracking_access_attempts` has zero RLS policies; even admin needs a bypassing function to read it.
- **Returns:** `jsonb` — `{ success: boolean, errorCode: 'NOT_AUTHORIZED'|null, summary: { since, until, totalRequests, success, invalidToken, revoked, expired, rateLimited, locked, uniqueIpFingerprints } | null }`. **Aggregate counts only** — never a raw row, never an IP fingerprint value, never a token hash.

### `cleanup_customer_tracking_access_attempts()` — Phase 7.1
- **Privilege:** `SECURITY DEFINER`, callable only by `service_role`.
- **Returns:** `jsonb` — `{ deletedSuccess, deletedOther, ranAt }`. Deletes `success`-outcome rows older than 30 days and all other outcomes older than 90 days. **Not scheduled by any migration** — pg_cron availability can't be assumed; see `ARCHITECTURE.md` for how to schedule it if your project has pg_cron, or run it manually otherwise.

### Auth helper functions (not directly callable by clients as RPCs — used inside RLS policies)
`auth_role()`, `auth_facility_id()`, `auth_courier_id()` — all `SECURITY DEFINER`, `stable`, resolve the caller's own `profiles`/`couriers` row without recursing back into the RLS policy being evaluated.

## Row Level Security summary

| Table | Facility user | Courier | Admin | Anon |
|---|---|---|---|---|
| `profiles` | own row only | own row only | all | — |
| `facilities` | own facility | — | all | — |
| `couriers` | — | own row | all | — |
| `deliveries` | own facility's rows (select, insert, update) | assigned-to-them rows (select only — **no direct update**, see below) | all (select, insert, update) | — |
| `delivery_events` | visible if parent delivery visible (select, insert) | visible if parent delivery visible (select, insert) | all | — |
| `proof_files` | visible if parent delivery visible (select) | visible if parent delivery visible (select); insert only for own assigned delivery | all | — |
| `invoices` | own facility (select) | — | all | — |
| `delivery_tracking_links` | own facility's deliveries (select; insert/update via RPC only) | — | all (select; insert/update via RPC only) | — |
| `customer_tracking_access_attempts` | **none** (RPC-only, aggregate only) | **none** | **none** (aggregate only, via RPC) | — |
| `audit_log` (Phase 8) | **none** | **none** | all (select only; writes via RPC only) | — |
| `sla_rules` (Phase 8) | **none** | **none** | all (select only; no insert/update/delete RPC yet) | — |
| `storage.objects` (`delivery-proofs` bucket) | own facility's deliveries (select, via signed URL) | own assigned deliveries (select + insert) | all (select) | — |
| `storage.objects` (`delivery-exception-photos` bucket, Phase 8) | own facility's deliveries (select, via signed URL) | own assigned deliveries (select + insert) | all (select) | — |

No table has ever had an `anon` policy, at any phase. The `Anon` column above is `—` for every row, deliberately — the sole anon-reachable surface in the entire project used to be one function (`customer_get_delivery_tracking`); as of Phase 7.1, even that function is revoked from `anon` — there is now **no anon-reachable database object at all**. The public tracking page reaches the database exclusively through the `customer-tracking` Edge Function, using a `service_role` key that never leaves that function's server-side runtime.

**Phase 5 change:** the `deliveries_update` policy's courier branch was removed. Before Phase 5, a courier could `UPDATE` their assigned delivery's `status` column directly via PostgREST to *any* value — RLS scoped *which rows*, not *which values*. Since `courier_update_delivery_status()` is `SECURITY DEFINER`, it's unaffected by this removal; it is now the only way a courier can change a delivery's status (and, as of Phase 6, only as far as `en_route_to_dropoff`).

**Phase 6 addition:** `storage.objects` RLS policies (`delivery_proofs_courier_insert`, `delivery_proofs_select`) were added, scoping the `delivery-proofs` bucket by the exact same three-way rule as `deliveries_select` — see `ARCHITECTURE.md`.

**Phase 7 addition:** `delivery_tracking_links` RLS (select/insert/update, admin + facility-own-facility) — no delete policy, links are revoked, never removed. No policy on any table grants `anon` anything; `delivery_tracking_links` has no anon access either, despite being the table `customer_get_delivery_tracking()` reads — that function is `SECURITY DEFINER` specifically so it can look the token up itself without needing a policy that would otherwise have to describe "the caller who possesses the matching token," which RLS has no way to express.

**Phase 7.1 addition:** `customer_get_delivery_tracking(text)` is revoked from `anon` and `authenticated` entirely — superseded by `customer_get_delivery_tracking_internal`, callable only by `service_role` (i.e. only from inside the `customer-tracking` Edge Function). `customer_tracking_access_attempts` has RLS enabled with **zero policies** for any role, including admin — stricter than every other table in this schema, since it exists purely for abuse detection and even admin only ever needs aggregates (`admin_get_tracking_abuse_summary`), never raw rows.

**Phase 8 addition:** `audit_log` gets an admin-only `SELECT` policy — unlike `customer_tracking_access_attempts`, this is a legitimate admin-facing feature (the Audit Log Viewer screen), so a direct read policy is appropriate; writes still only ever happen through `write_audit_log()`. `sla_rules` similarly gets an admin-only `SELECT` policy. `exceptions`/`deliveries`/`couriers` gain new columns (see Tables above) but no new RLS policies — the existing three-way visibility rule already covers them. `admin_assign_courier_to_delivery`'s old 2-argument signature is dropped (see the RPC entry above) rather than left as a second, unaudited overload.

## Realtime publication

`deliveries` and `delivery_events` are added to the `supabase_realtime` publication (`supabase/migrations/0003_realtime_dispatch.sql`). Adding a table to this publication does not bypass RLS — Supabase Realtime evaluates each connected client's RLS-permitted rows before delivering a Postgres Changes event to them. See `ARCHITECTURE.md` for the one documented gap in this (visibility-loss events aren't delivered) and its mitigation.

**`delivery_tracking_links` is deliberately NOT added to this publication.** The customer tracking screen does not use Postgres Changes at all — see `ARCHITECTURE.md`'s "Why polling, not Postgres Changes realtime" for the full reasoning (in short: the `anon` role has no RLS-permitted visibility of these tables, so a Postgres Changes subscription as `anon` would silently receive nothing).

`REPLICA IDENTITY` was left at its default for both tables — the app's Realtime usage treats every event as an invalidation signal, not a payload to diff, so the `OLD` row data plain `REPLICA IDENTITY` provides is not needed. A future phase doing payload-based optimistic updates would need `REPLICA IDENTITY FULL` on the relevant table first.

## Migration files

Applied in order, each idempotent and safe to re-run:

1. `0001_courier_sign_out_precheck.sql` — sign-out gate RPC (Phase 4 refinement round; current revision returns structured jsonb, not a raised exception).
2. `0002_courier_jobs.sql` — courier job list/detail RPC, courier status-transition RPC, first tightening of `deliveries_update` (removed the courier branch).
3. `0003_realtime_dispatch.sql` — atomic admin assignment RPC, Realtime publication membership for `deliveries`/`delivery_events`.
4. `0004_proof_of_delivery.sql` — extends `proof_files`/`deliveries`, creates the private `delivery-proofs` Storage bucket + RLS, adds the four proof RPCs, modifies `courier_update_delivery_status` to remove the `delivered` bypass.
5. `0005_proof_hardening.sql` — extends `proof_files` with metadata/retention columns and the photo-limit trigger, extends `courier_finalize_proof_upload` with metadata/signature-quality validation, adds `courier_remove_proof_photo`, extends `courier_verify_proof_and_mark_delivered` with the pre-completion storage-integrity re-check.
6. `0006_customer_tracking.sql` — creates `delivery_tracking_links` + RLS, adds `create_delivery_tracking_link`/`revoke_delivery_tracking_link`/`regenerate_delivery_tracking_link` (admin/facility) and `customer_get_delivery_tracking` (the sole anon-reachable RPC — later revoked in 0007).
7. `0007_customer_tracking_rate_limits.sql` — creates `customer_tracking_access_attempts` (zero RLS policies), `customer_tracking_rate_limit_config`, `log_customer_tracking_attempt`, `customer_get_delivery_tracking_internal` (`service_role`-only), `admin_get_tracking_abuse_summary`, `cleanup_customer_tracking_access_attempts`; revokes `anon`/`authenticated` from `customer_get_delivery_tracking`.
8. `0008_operations_administration.sql` — adds `exception_type`/`courier_availability_status` enums; extends `exceptions`/`deliveries`/`couriers`; creates `audit_log` and `sla_rules` (+ seed data) with admin-only `SELECT` RLS; creates the `delivery-exception-photos` Storage bucket + RLS; adds `write_audit_log`/`recompute_courier_availability` (internal helpers), `courier_report_exception`, `courier_create_exception_photo_upload`, `admin_resolve_exception`, `admin_cancel_delivery`, `courier_set_availability`, `admin_set_courier_availability`, `log_user_login`, `admin_get_operations_kpis`, `admin_get_sla_overview`; drops and recreates `admin_assign_courier_to_delivery` with an added `p_reason` parameter.
9. `0009_phase8_regression_fixes.sql` — converts `admin_assign_courier_to_delivery` and `courier_set_availability` from `SECURITY INVOKER` to `SECURITY DEFINER` (their nested calls to the Phase 8 internal helpers `write_audit_log`/`recompute_courier_availability` had no execute grant under `SECURITY INVOKER` and failed on every call); hardens `admin_assign_courier_to_delivery`'s admin check from `<>` to the NULL-safe `IS DISTINCT FROM`. Fixes a regression, adds no new capability. See `docs/PHASE_8_REGRESSION_REPORT.md`.
10. `0010_courier_profile_consistency.sql` — adds trigger function `ensure_courier_row_for_role()` + trigger `profiles_ensure_courier_row` (`AFTER INSERT OR UPDATE OF role ON profiles`), which inserts a `couriers` row (`active = false, availability_status = 'offline'`) whenever a profile's role is or becomes `'courier'`, if one doesn't already exist (`ON CONFLICT (profile_id) DO NOTHING`); backfills every pre-existing orphaned courier profile the same way. See `docs/PHASE_8_REGRESSION_REPORT.md`.
11. `0011_courier_availability_active_gate.sql` — `courier_set_availability` now rejects `p_status = 'available'` with `ACCOUNT_INACTIVE` when the calling courier's `couriers.active` is not `true` (NULL-safe `IS NOT TRUE` check, evaluated before `ALREADY_BUSY`). `break` is unaffected. See `docs/BUSINESS_RULES.md` and `docs/PHASE_8_REGRESSION_REPORT.md`.

`supabase/schema.sql` is the cumulative source of truth for a fresh install — every migration's changes are also reflected there (as edits to the original `CREATE TABLE` statements and function bodies, not as appended `ALTER TABLE`s, so a fresh install reads cleanly top to bottom).

## Edge Functions

`supabase/functions/customer-tracking/index.ts` — the public gateway in front of `customer_get_delivery_tracking_internal`. Not part of `supabase/schema.sql` (Edge Functions are deployed separately via the Supabase CLI, not SQL). See `ARCHITECTURE.md` for the full request flow and `SECURITY_GUIDE.md`/this file's deployment section for environment variables and deployment commands.
