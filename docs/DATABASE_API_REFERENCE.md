# Database & API/RPC Reference — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 hardens the Phase 6 proof-of-delivery RPCs and schema — below). Source of truth for schema is `supabase/schema.sql`; this document summarizes and explains it.

## Tables

| Table | Purpose |
|---|---|
| `profiles` | One row per `auth.users` row. `role` (`facility_user`/`courier`/`admin`), `facility_id` (nullable, facility users only). Auto-created by the `handle_new_user()` trigger on signup. |
| `facilities` | Healthcare facilities that request deliveries. |
| `couriers` | One row per courier, linked to `profiles` via `profile_id`. `active` = account enabled (not live presence). |
| `deliveries` | The core delivery record — pickup/dropoff details, `item_type`, `urgency`, `status`, timestamps, and (Phase 6) proof-verification metadata: `courier_confirmed`, `recipient_name`, `delivery_notes`, `proof_verified_at`, `proof_verified_by`. |
| `delivery_events` | Append-only chain-of-custody log, one row per assignment/transition/proof action. |
| `proof_files` | **Live as of Phase 6.** One row per uploaded photo/signature: `file_type`, `storage_path` (unique), `mime_type`, `file_size_bytes`, `captured_at`, and (Phase 6.1) `width`, `height`, `orientation`, `image_hash`, `archived`, `archived_at`. At most one `signature` row per delivery (partial unique index); at most 10 `photo` rows per delivery (`proof_files_photo_limit` trigger, Phase 6.1). |
| `exceptions` | Schema exists; unused by the app so far (no reporting flow built yet). |
| `invoices` | Schema exists; unused by the app so far. |

### Enums

`profile_role`, `delivery_status`, `delivery_urgency`, `delivery_item_type`, `proof_file_type`, `invoice_status` — see `supabase/schema.sql` for exact values. Phase 6 reuses the existing `photo`/`signature` values of `proof_file_type` rather than adding new ones.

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
| `proof_files` | visible if parent delivery visible (select) | visible if parent delivery visible (select); insert only for own assigned delivery | all |
| `invoices` | own facility (select) | — | all |
| `storage.objects` (`delivery-proofs` bucket) | own facility's deliveries (select, via signed URL) | own assigned deliveries (select + insert) | all (select) |

**Phase 5 change:** the `deliveries_update` policy's courier branch was removed. Before Phase 5, a courier could `UPDATE` their assigned delivery's `status` column directly via PostgREST to *any* value — RLS scoped *which rows*, not *which values*. Since `courier_update_delivery_status()` is `SECURITY DEFINER`, it's unaffected by this removal; it is now the only way a courier can change a delivery's status (and, as of Phase 6, only as far as `en_route_to_dropoff`).

**Phase 6 addition:** `storage.objects` RLS policies (`delivery_proofs_courier_insert`, `delivery_proofs_select`) were added, scoping the `delivery-proofs` bucket by the exact same three-way rule as `deliveries_select` — see `ARCHITECTURE.md`.

## Realtime publication

`deliveries` and `delivery_events` are added to the `supabase_realtime` publication (`supabase/migrations/0003_realtime_dispatch.sql`). Adding a table to this publication does not bypass RLS — Supabase Realtime evaluates each connected client's RLS-permitted rows before delivering a Postgres Changes event to them. See `ARCHITECTURE.md` for the one documented gap in this (visibility-loss events aren't delivered) and its mitigation.

`REPLICA IDENTITY` was left at its default for both tables — the app's Realtime usage treats every event as an invalidation signal, not a payload to diff, so the `OLD` row data plain `REPLICA IDENTITY` provides is not needed. A future phase doing payload-based optimistic updates would need `REPLICA IDENTITY FULL` on the relevant table first.

## Migration files

Applied in order, each idempotent and safe to re-run:

1. `0001_courier_sign_out_precheck.sql` — sign-out gate RPC (Phase 4 refinement round; current revision returns structured jsonb, not a raised exception).
2. `0002_courier_jobs.sql` — courier job list/detail RPC, courier status-transition RPC, first tightening of `deliveries_update` (removed the courier branch).
3. `0003_realtime_dispatch.sql` — atomic admin assignment RPC, Realtime publication membership for `deliveries`/`delivery_events`.
4. `0004_proof_of_delivery.sql` — extends `proof_files`/`deliveries`, creates the private `delivery-proofs` Storage bucket + RLS, adds the four proof RPCs, modifies `courier_update_delivery_status` to remove the `delivered` bypass.
5. `0005_proof_hardening.sql` — extends `proof_files` with metadata/retention columns and the photo-limit trigger, extends `courier_finalize_proof_upload` with metadata/signature-quality validation, adds `courier_remove_proof_photo`, extends `courier_verify_proof_and_mark_delivered` with the pre-completion storage-integrity re-check.

`supabase/schema.sql` is the cumulative source of truth for a fresh install — every migration's changes are also reflected there (as edits to the original `CREATE TABLE` statements and function bodies, not as appended `ALTER TABLE`s, so a fresh install reads cleanly top to bottom).
