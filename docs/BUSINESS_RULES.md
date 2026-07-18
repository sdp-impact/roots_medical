# Business Rules — Roots Medical Courier

**Version:** 1.5 (Phase 8 adds operations/administration rules, below)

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

**As of Phase 8, a courier CAN report an exception** (`courier_report_exception`) at any active delivery stage — this sets `status = 'exception'`, which is not part of the forward chain above and can only be entered this way or exited via `admin_resolve_exception`/`admin_cancel_delivery`. A courier still cannot cancel a delivery — that remains admin-only (`admin_cancel_delivery`, Phase 8).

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

Admin can assign or reassign a courier at any point before `delivered`/`cancelled` (`admin_assign_courier_to_delivery`, `DELIVERY_LOCKED` rejects otherwise). Assigning to a `requested` delivery bumps its status to `assigned`; reassigning an already-in-progress delivery preserves its current status and only changes `assigned_courier_id`. **As of Phase 8**, this call accepts an optional reason (required by neither the UI nor the RPC — recorded when supplied, on both `delivery_events` and `audit_log`) and recomputes availability for both the outgoing and incoming courier.

## Exception reporting and resolution (Phase 8)

- A courier reports an exception (`courier_report_exception`) from any active, non-terminal delivery stage — not only at drop-off. This sets `deliveries.status = 'exception'` and snapshots the delivery's prior status (`exceptions.delivery_status_at_time`) so it can be resumed correctly later.
- `exception_type` is a structured enum (`recipient_unavailable`, `incorrect_address`, `facility_closed`, `access_denied`, `vehicle_issue`, `package_damaged`, `weather_delay`, `traffic_delay`, `customer_refusal`, `other`). Notes are always required; `other` additionally requires ≥10 characters, so a courier can't select "Other" and leave dispatch guessing.
- A photo attachment is optional. When supplied, it's re-validated server-side the same way a proof photo is (path prefix must match the delivery, object must actually exist in Storage).
- A delivery already in `exception` cannot be reported into exception again (`ALREADY_EXCEPTION`) — resolve the existing one first.
- Only an admin can resolve an exception (`admin_resolve_exception`), and only by moving the delivery to one of the four in-flight courier statuses (`assigned`/`en_route_to_pickup`/`picked_up`/`en_route_to_dropoff`) — never directly to `delivered` (that still requires the full proof-of-delivery flow) and never back to `requested`. The admin UI defaults the resume target to the exception's own `delivery_status_at_time` snapshot.
- Reporting or resolving an exception recomputes the courier's availability (see below) — an exception doesn't change whether a courier counts as "busy," since the delivery is still theirs and still unresolved.

## Delivery cancellation (Phase 8)

- **Admin-only.** No facility or courier role can cancel a delivery.
- Blocked once a delivery is already `delivered` or `cancelled` (`DELIVERY_LOCKED`) — cancellation is terminal, and there is no RPC to un-cancel or resume a cancelled delivery.
- A cancellation reason is **required**, not optional (`REASON_REQUIRED` if blank) — unlike a reassignment reason, which is optional context.
- Cancelling recomputes the assigned courier's availability (frees them if this was their only active delivery) and writes both a `delivery_events` row and an `audit_log` row.

## Courier availability (Phase 8)

A courier has two independent status concepts, and they must not be confused in UI copy:

1. **`couriers.active`** (Phase 4) — whether the courier's account is enabled at all. Set by admin only, unrelated to Phase 8.
2. **`couriers.availability_status`** (Phase 8) — dispatch-facing status: `available`, `busy`, `offline`, or `break`.

Rules for `availability_status`:

- **`busy` is always computed, never set directly by any role.** `recompute_courier_availability()` runs after every RPC that changes a courier's active-delivery count (assign/reassign, report/resolve exception, cancel) and sets `busy` if the courier has ≥1 delivery in an active in-flight status (`assigned`/`en_route_to_pickup`/`picked_up`/`en_route_to_dropoff`/`exception`), or clears it back to `available` if not. Neither `courier_set_availability` nor `admin_set_courier_availability` accepts `busy` as a target that then "sticks" independent of reality — the next recompute would just correct it.
- **A courier can self-service between `available` and `break` only** (`courier_set_availability`). Requesting `available` while the courier has an active delivery is rejected (`ALREADY_BUSY`) — you cannot manually override the computed `busy` state.
- **Only an administratively active courier (`couriers.active = true`) may set themselves `available`** (0011). Requesting `available` while `active` is not `true` is rejected with `ACCOUNT_INACTIVE`, checked before `ALREADY_BUSY` — a courier account that hasn't been reviewed/activated by an admin can never make itself look dispatch-ready, regardless of its delivery load. `break` is unaffected by this rule — it's still selectable by an inactive courier, since it doesn't make them dispatchable either way. (A `couriers` row created via the `profiles.role = 'courier'` trigger or its backfill, 0010, always starts `active = false`, precisely so this gate applies to it immediately.)
- **Only an admin can set `offline`, or override any courier to any state** (`admin_set_courier_availability`) — unaffected by the `active` gate above, which applies only to a courier's own self-service call. This phase has no courier-initiated "go offline" / "clock out" flow — a courier who wants to stop receiving jobs sets `break`, or contacts dispatch. `offline` is the default for newly created courier accounts.
- Every availability change is written to `audit_log` (`courier_availability_changed`), with the old and new value when changed by an admin.
- **Courier activation is not available in the mobile app** — there is no UI anywhere in this project to change `couriers.active`, for any role. It remains a Supabase/manual administrative action (direct SQL/Dashboard) until the web Admin/Operations Portal is built (see `ROADMAP.md`). An inactive courier also remains excluded from delivery assignment/reassignment eligibility (`fetchActiveCouriers()` filters `.eq('active', true)`) — the availability gate above and the assignment-eligibility filter are two independent, consistent enforcements of the same underlying rule, not overlapping ones.

## SLA monitoring (Phase 8)

- Per-`delivery_urgency` thresholds live in `sla_rules` (seeded defaults — standard: 360min delivery / priority: 180min / stat: 60min — editable only via direct SQL Editor access this phase, no admin RPC yet).
- `admin_get_sla_overview()` evaluates every currently-active (non-terminal) delivery's elapsed time since `created_at` against its urgency tier's `delivery_minutes` threshold: **green** if under 80% of the threshold, **yellow** ("Approaching SLA") from 80% up to the threshold, **red** ("SLA Exceeded") once past it.
- This is a monitoring/display feature only this phase — no automatic escalation, reassignment, or notification fires when a delivery goes yellow/red. The schema and RPC are structured to make a future notification phase (see `ROADMAP.md`) straightforward to add on top.

## Audit log coverage (Phase 8)

`audit_log` is a general-purpose administrative trail, broader in scope than `delivery_events` (which stays delivery-specific and visible to any party on that delivery, unchanged). Coverage is scoped honestly:

- **Recorded:** every Phase 8 RPC's effect (exception reported/resolved, delivery cancelled, delivery assigned/reassigned, courier availability changed, user login).
- **Not recorded:** Phase 1–7.1 RPCs are not retroactively instrumented — this is a new capability introduced in Phase 8, not a rewrite of prior phases (see the "Do not redesign completed phases" constraint this phase operated under). Nothing that happened before this phase shipped appears in `audit_log`.
- **Not recorded (no code path exists to change it):** role changes — there is no UI anywhere in the app to change a `profiles.role`, so there is nothing to audit yet. The table schema doesn't need to change if that's added later; only a new call site would.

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

## Customer tracking access (Phase 7)

**Access model decision:** this schema has no customer/contact identity table and no customer role — `dropoff_contact_name`/`dropoff_contact_phone` on `deliveries` are plain text fields, not linked to any `auth.users` row. Building authenticated customer accounts would mean inventing a new identity system with no existing product requirement behind it. Per the Phase 7 brief's own instruction not to fake a dashboard when accounts aren't supported, this phase implements **secure tracking-link access only**. Authenticated customer accounts remain a documented future option — see `ROADMAP.md`.

- A tracking link is a 256-bit random token (`delivery_tracking_links.token_hash` stores only its SHA-256 hash — the raw token is never persisted and is returned to the issuing admin/facility user exactly once, at creation/regeneration time).
- At most one **active** link per delivery at a time (`delivery_tracking_links_one_active_per_delivery` partial unique index). Regenerating atomically revokes the previous link and issues a new one in the same call.
- Links expire 30 days after issuance (`expires_at`, set server-side at creation — not configurable this phase) and can be revoked at any time by an admin or facility user (own facility's deliveries only).
- Once a link is revoked or expired, `customer_get_delivery_tracking()` returns a structured rejection and no delivery data — permanently; there is no "unrevoke."
- Creating a *new* link for a delivery that already has an active one is rejected (`ACTIVE_LINK_EXISTS`) rather than silently handing back the existing link's info — the existing raw token cannot be recovered, so the caller must explicitly regenerate (which invalidates the old link) if they need a working link again.
- The customer-facing RPC never distinguishes "no such token" from "malformed token" (both `INVALID_TOKEN`) — a guesser learns nothing about whether any token near their guess is real. It does distinguish `REVOKED`/`EXPIRED` once a token hash-matches a real row, which leaks nothing further: reaching that branch already requires possessing a real, previously-valid, cryptographically unguessable token.
- **Customer-visible fields are a fixed, curated projection** — reference (derived from the tracking link's own id, not the delivery's), status, city/state-level pickup/dropoff summary (no street address), scheduled/delivered timestamps, courier **first name only**, a filtered timeline (internal-only event types like `courier_reassigned`, `delivery_photo_uploaded`, `tracking_link_created` are dropped), a `proofAvailable` boolean, and — only once `delivered` — the recipient confirmation name. See `SECURITY_GUIDE.md` for the full exclusion list.
- **No customer-visible proof photos or signature this phase.** The brief allows defaulting to a minimal proof indicator when introducing a new visibility-policy field isn't yet justified by a real product requirement — that's the choice made here: `proofAvailable` is a boolean only, never a signed URL. A future phase could add an explicit `customer_proof_visible` policy field if/when photo visibility is actually wanted.
- No Postgres Changes realtime for the tracking screen — the anon role has no RLS-permitted visibility of `deliveries`/`delivery_events` at all (by design), so a Postgres Changes subscription as anon would silently receive nothing. The tracking screen instead polls the same curated RPC on a timer while open. See `ARCHITECTURE.md`.

## Customer tracking abuse protection (Phase 7.1)

Phase 7's `customer_get_delivery_tracking(text)` RPC is now **revoked from `anon` and `authenticated` entirely** — it is left installed for reference but unreachable by any client. The public tracking page (`app/track/[token].tsx`) instead calls a new Edge Function, `customer-tracking`, which is the sole entry point from here on. See `ARCHITECTURE.md` for the full gateway design.

- **Rate limiting is dimensioned across IP, failure pattern, and token** — not just a flat request cap. An IP fingerprint (never the raw IP — see below) is limited to 20 requests/5min and 100/hour; repeated *failed* (invalid/revoked/expired) attempts from one fingerprint escalate through a 2s → 4s → 8s cooldown and then a temporary lockout; a single token is separately capped at 30 requests/5min regardless of which IP(s) are polling it. All thresholds live in one place, `customer_tracking_rate_limit_config()`, documented as initial operational defaults subject to tuning.
- **Lockouts are temporary and escalate with repeat offenses**, not permanent: 5 minutes the first time in 24 hours, 15 minutes the second, 1 hour for the third and beyond. There is no permanent block of any kind — see `PRD.md`'s non-goals.
- **Rate-limit evaluation is atomic per IP fingerprint.** `customer_get_delivery_tracking_internal()` takes a Postgres advisory lock keyed on the fingerprint before reading any counters, so two concurrent requests from the same fingerprint cannot both read "9 attempts" and both slip past a limit of 10 — the second waits for the first's logged attempt to commit.
- **A normal visitor's default 20-second polling never trips any limit** — 20s polling is 15 requests/5min, comfortably under every threshold above. This was a deliberate constraint on the threshold values, not a coincidence.
- **The IP fingerprint is never the raw IP address.** It's an HMAC-SHA256 of the (normalized) IP, keyed by a secret (`TRACKING_IP_HMAC_SECRET`) that exists only in the Edge Function's runtime environment and is never sent to, or stored in, Postgres. An unsalted/unkeyed hash was deliberately rejected — IPv4's address space (2^32) is small enough to be reversible by brute force without a secret key.
- **The customer-facing rejection for an invalid/revoked/expired token is uniform in HTTP status and response shape** (404, same JSON envelope) across all three — a prober measuring status/size/timing learns nothing about which of the three applies to a token they don't already possess. The specific `errorCode` value returned is still one of `INVALID_TOKEN`/`REVOKED`/`EXPIRED`, since distinguishing them is meaningful and safe *once the caller already holds a real, previously-valid, cryptographically unguessable token* — reaching that branch at all is not something an anonymous guesser can do. This reconciles Phase 7's original UX reasoning (distinct, helpful copy for a legitimate visitor) with Phase 7.1's anti-enumeration requirement.
- **Rate-limited requests never reveal which limit was hit.** A 429 always returns the same generic `RATE_LIMITED` code and a `Retry-After` value — whether the underlying cause was the IP volume limit, the failed-attempt cooldown, a full lockout, or the per-token limit is recorded precisely in the database log (for admin visibility) but never in the HTTP response.

## Data visibility (who can see what)

- **Facility user** — their own facility's deliveries only (`facility_id = auth_facility_id()`).
- **Courier** — deliveries currently assigned to them only (`assigned_courier_id = auth_courier_id()`). Once reassigned away, they lose visibility — including of that delivery's future `delivery_events`.
- **Admin** — everything, unconditionally.

This is enforced by RLS on every table, not by UI route-hiding — a courier changing a delivery ID in the URL, or calling an RPC directly, gets the same "not available" result the UI would have shown them. `storage.objects` RLS (Phase 6, `delivery-proofs` bucket) mirrors this exact three-way rule — see `ARCHITECTURE.md`.

- **Anonymous/customer (Phase 7)** — zero table access, always. The only reachable path is `customer_get_delivery_tracking()`, a single `SECURITY DEFINER` RPC parameterized by an opaque token, never a delivery ID or facility/courier identity. No RLS policy on `deliveries`, `delivery_events`, `proof_files`, or `delivery_tracking_links` grants the `anon` role anything.
