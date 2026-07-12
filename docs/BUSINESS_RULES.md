# Business Rules — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 hardens the Phase 6 proof-of-delivery rules, below — the underlying business rule is unchanged)

## Delivery status lifecycle

`delivery_status` enum: `requested`, `assigned`, `en_route_to_pickup`, `picked_up`, `en_route_to_dropoff`, `delivered`, `exception`, `cancelled`.

There is **no distinct "accepted" state** separate from `assigned` — when a courier is assigned, that is the acceptance point in this model. A courier's "Accept & Start Pickup" UI action performs the `assigned → en_route_to_pickup` transition in one step.

### Courier-driven transitions (enforced by `courier_update_delivery_status`)

```
assigned → en_route_to_pickup → picked_up → en_route_to_dropoff
```

**As of Phase 6, this function no longer accepts a transition to `delivered`.** The final leg is handled exclusively by `courier_verify_proof_and_mark_delivered()` (below), which enforces the proof-of-delivery requirement. Before Phase 6, `courier_update_delivery_status` allowed `en_route_to_dropoff → delivered` directly — that path was closed specifically to prevent bypassing proof capture; calling the old RPC with `p_next_status = 'delivered'` today returns `INVALID_TRANSITION`.

Rejected, with a stable machine-readable code, never a parsed error string:

- `NOT_A_COURIER` — caller has no `couriers` row.
- `DELIVERY_NOT_FOUND` — delivery doesn't exist, or isn't assigned to the caller (these are indistinguishable by design — a courier never learns whether an ID belongs to someone else or doesn't exist at all).
- `DELIVERY_LOCKED` — delivery is already `delivered` or `cancelled`.
- `INVALID_TRANSITION` — requested transition isn't the single legal next step from the current status (covers skipped, reversed, and sideways moves, and now also covers any attempt to reach `delivered` through this function).

A courier cannot cancel a delivery or report an exception in the current implementation (see `ROADMAP.md`) — those remain admin/facility-only actions today.

## Proof of delivery (Phase 6)

**A courier may mark a delivery `delivered` only after the server confirms all three requirements are met** — never a client-only flag:

1. At least one delivery photo (`proof_files` row with `file_type = 'photo'`).
2. A recipient signature (`proof_files` row with `file_type = 'signature'` — at most one per delivery; a new signature supersedes the prior one rather than accumulating).
3. Explicit courier confirmation, passed as `p_courier_confirmed = true` to the completion call itself (not a separately-persisted precondition — see below).

This is currently a single, global policy (photo + signature + confirmation, for every delivery). The schema has no per-facility or per-delivery configurable proof requirement — if that's wanted later, it would need a new column (e.g. on `facilities` or `deliveries`) and the completion RPC would need to branch on it; today's implementation hardcodes the Phase 6 default described above.

### `courier_verify_proof_and_mark_delivered` — the only path to `delivered`

Requires current status `en_route_to_dropoff` (proof capture is only meaningful on the final leg — a courier cannot capture or submit proof at any earlier stage; `courier_create_proof_upload`/`courier_finalize_proof_upload` both reject with `INVALID_DELIVERY_STATUS` outside that one status). Atomically, in one transaction:

- Validates photo/signature/confirmation are all present (`PHOTO_REQUIRED`, `SIGNATURE_REQUIRED`, `COURIER_CONFIRMATION_REQUIRED` if not).
- Updates `deliveries`: `status = 'delivered'`, `delivered_at`, `courier_confirmed = true`, `recipient_name`, `delivery_notes`, `proof_verified_at`, `proof_verified_by`.
- Writes two `delivery_events` rows: `proof_of_delivery_verified` and `delivered`.

Additional rejections: `NOT_A_COURIER`, `DELIVERY_NOT_FOUND` (not found/not yours, indistinguishable), `DELIVERY_LOCKED` (already `delivered`/`cancelled` — this is also how a repeated completion attempt is rejected safely rather than double-processed).

### Multi-photo, removal, and quality validation (Phase 6.1)

- **1–10 photos per delivery.** Enforced both in `courier_finalize_proof_upload` (returns `PHOTO_LIMIT_REACHED`) and by the `proof_files_photo_limit` trigger (DB-level backstop — a plain `CHECK` constraint can't express a cross-row count, so this is a `BEFORE INSERT` trigger instead).
- **A courier can remove an uploaded photo, but only before verification.** `courier_remove_proof_photo()` hard-deletes a `proof_files` row of `file_type = 'photo'`, but only while the delivery is still `en_route_to_dropoff` (not yet `delivered`/`cancelled`). Once `courier_verify_proof_and_mark_delivered` succeeds, proof becomes the permanent record — no delete path exists for any role, for any proof file type, from that point on. The underlying Storage object is left in place when a photo is removed (consistent with the existing orphaned-retake limitation).
- **Signature quality is enforced server-side, not just client-side.** `courier_finalize_proof_upload` requires a signature's stroke count, total path length, and bounding-box diagonal to clear minimum thresholds (currently ≥1 stroke, ≥60px total path length, ≥40px bounding-box diagonal), returning `SIGNATURE_TOO_SMALL` otherwise. A signature finalize call missing any of these inputs is rejected the same way — the server never assumes "no metrics supplied" means "the client already checked it's fine." `SignatureCaptureModal` performs the identical check client-side first, purely so the recipient gets instant feedback without a round trip.
- **Storage integrity is re-checked immediately before completion.** `courier_verify_proof_and_mark_delivered` now also verifies, for every non-archived `proof_files` row on the delivery, that its Storage object exists, that object's path belongs to this delivery, and (where both sides have the data) that its recorded MIME type and file size match what Storage itself reports — failing closed with `PROOF_INTEGRITY_FAILED` if not. This is on top of, not instead of, the existing photo/signature presence checks.
- **Photo/signature metadata** (`width`, `height`, `orientation`, `image_hash`) is captured when available. `width`/`height`/`image_hash` are client-supplied and bounds/format-validated server-side, not independently re-derived (Postgres has no image-decoding capability; true server-side derivation would need a Storage-triggered Edge Function — out of scope this phase). `orientation` is the one field genuinely computed server-side, from `width`/`height`. `image_hash` exists for a future exact-duplicate-detection feature; **no duplicate detection is implemented**.
- **Retention:** proof files are never hard-deleted by the application once a delivery is verified. `proof_files.archived`/`archived_at` exist for a future archival workflow but are never set by any current code path — see `SECURITY_GUIDE.md` for the recommended future retention policy.

### Why confirmation isn't a separate persisted step

The product spec's "Courier confirmation" checklist item is UI-level state (a checkbox) until the moment `courier_verify_proof_and_mark_delivered` is called — it is bundled into that one atomic call rather than saved via an earlier, separate mutation. This was a deliberate choice ("prefer one atomic server-authoritative operation instead of separate client-controlled verification and delivery completion") — there is no window where `courier_confirmed = true` exists in the database without the delivery also being `delivered`.

### Admin-driven transitions

Admin can assign or reassign a courier at any point before `delivered`/`cancelled` (`admin_assign_courier_to_delivery`, `DELIVERY_LOCKED` rejects otherwise). Assigning to a `requested` delivery bumps its status to `assigned`; reassigning an already-in-progress delivery preserves its current status and only changes `assigned_courier_id`.

## "Active" vs. "completed" — the one rule three places depend on

**A delivery is active if `status NOT IN ('delivered', 'cancelled')`.** This exact rule is implemented independently in three places and must be kept in sync if the terminal-status set ever changes:

1. `courier_sign_out_precheck()` (SQL) — a courier cannot sign out while they have one or more active deliveries.
2. `ACTIVE_DELIVERY_STATUSES` (`src/lib/deliveryDisplay.ts`, TypeScript) — drives the Active/Completed grouping on the courier Jobs screen and the "active" stat on every dashboard.
3. `courier_get_assigned_deliveries()` / `courier_update_delivery_status()` (SQL) — the `for update` lock and transition checks key off the same terminal set.

If a new terminal status is ever added to the enum, all three must be updated together — there is no single source of truth enforced by the type system across the SQL/TypeScript boundary; this is a documented risk, not an automated guarantee.

## Sign-out gate

A courier cannot sign out while `activeDeliveries > 0` (per the rule above). This is enforced **server-side** in `courier_sign_out_precheck()` — the client's pre-tap check is a UX convenience, not the security boundary; the RPC is the source of truth and cannot be bypassed by client-side state manipulation. `accountActive` (mirrors `couriers.active`) reflects whether the courier's account is enabled, **not** live availability — the schema has no online/offline column, and this field must never be labeled "Online"/"Offline" in UI copy.

## Chain of custody

Every assignment and every status transition writes exactly one `delivery_events` row, atomically with the state change (same RPC call = same Postgres transaction). This is the audit trail: `event_type`, `status`, `actor_profile_id`, `notes`, `created_at`. Reassignment is recorded distinctly from a fresh assignment (`courier_reassigned` vs. `courier_assigned`) so the audit trail shows *why* an assignment changed, not just that it did.

## Data visibility (who can see what)

- **Facility user** — their own facility's deliveries only (`facility_id = auth_facility_id()`).
- **Courier** — deliveries currently assigned to them only (`assigned_courier_id = auth_courier_id()`). Once reassigned away, they lose visibility — including of that delivery's future `delivery_events`.
- **Admin** — everything, unconditionally.

This is enforced by RLS on every table, not by UI route-hiding — a courier changing a delivery ID in the URL, or calling an RPC directly, gets the same "not available" result the UI would have shown them. `storage.objects` RLS (Phase 6, `delivery-proofs` bucket) mirrors this exact three-way rule — see `ARCHITECTURE.md`.
