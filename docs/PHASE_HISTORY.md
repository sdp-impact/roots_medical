# Phase History — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 added below; Phases 1–4 reconstructed retroactively from their implementation and prior delivery reports).

## Phase 1 — Foundation

Expo Router scaffold, TypeScript, Supabase client, dark clinical-logistics design system (theme tokens + shared components), role-based navigation placeholders (facility/courier/admin), mock-data-driven screens throughout. No real auth or data yet.

## Phase 2 — Auth & Facility Live Data

Real Supabase Auth (email/password), `AuthContext`, `Stack.Protected` role-based route guards, initial `supabase/schema.sql` (all core tables, enums, RLS policies, `handle_new_user()` trigger). Facility portal wired to live data: create delivery request, delivery list, delivery detail with chain-of-custody timeline. Admin/courier screens remained mock-data-driven.

## Phase 3A — Admin Live Data

Facility dashboard, admin dashboard, admin deliveries list, admin delivery detail, and admin couriers list all moved to live Supabase queries (`src/lib/adminQueries.ts`, `src/lib/deliveryQueries.ts`). Admin gained courier assignment (initially two separate client calls — update + insert, not atomic; fixed in Phase 5). Courier screens remained mock-data-driven.

## Phase 4 — Courier Sign-Out Gate & Live Courier Jobs

Two sub-phases, delivered incrementally:

- **Sign-out gate:** a courier cannot sign out while they have active deliveries. Iterated through several refinements — moved from client-only logic, to a `SECURITY DEFINER` RPC that originally *raised* an exception for the blocked case (`ACTIVE_DELIVERIES_EXIST`), to the current structured-jsonb-response design (`courier_sign_out_precheck()`) that never requires the client to parse error text. The `online`/`Online`/`Offline` field was renamed to `accountActive` after review flagged that `couriers.active` represents account status, not live presence.
- **Live courier Jobs:** replaced the courier Jobs screen's mock data with `courier_get_assigned_deliveries()` and `courier_update_delivery_status()` — the first RPCs establishing the "structured rejection, never raised for expected cases" pattern later reused throughout. Removed now-fully-orphaned Phase 1 mock components (`DeliveryCard`, `StatusBadge`, `Timeline`, `mockData.ts`, `types/delivery.ts`) once their only remaining consumer (the mock courier screens) was deleted.

## Phase 5 — Real-Time Dispatch & Live Operations

**This phase is not a complete application — it adds real-time synchronization on top of the existing request/refresh model.**

- Added `src/lib/realtime.ts`: three purpose-built Supabase Realtime (Postgres Changes) subscription helpers, all treating events as invalidation signals rather than payloads to merge — see `ARCHITECTURE.md` for why.
- Courier Jobs screen: live assignment/reassignment/cancellation detection via before/after list diffing, in-app notification banners (deduplicated per session), brief highlight animation for newly assigned jobs, periodic reconciliation (45s) to bound the one case Postgres Changes can't signal (visibility loss).
- Courier delivery detail: live status/timeline updates, same periodic reconciliation, gained pull-to-refresh (previously had none).
- Admin dashboard: live metrics + recent activity, gained pull-to-refresh.
- Admin deliveries list: live updates, courier-progress notification banners (diff-based status-change detection).
- Admin delivery detail: live delivery + timeline updates, action availability (assign/reassign button) now correctly hides once a delivery is locked (`delivered`/`cancelled`).
- **`admin_assign_courier_to_delivery()`** — new atomic RPC replacing the Phase 3A two-call assignment pattern; also distinguishes reassignment from fresh assignment in the audit trail.
- **RLS tightened further**: added `deliveries` and `delivery_events` to the Realtime publication; this required no RLS policy changes (existing policies already govern realtime visibility).
- Non-blocking "live updates unavailable" connection banner (`useConnectionWarning` hook, shared across 5 screens), shown only after a sustained (>10s) disconnect, with automatic reconciliation on reconnect.
- First documentation set written (this file and its siblings in `docs/`) — none existed before this phase.

## Phase 6 — Proof of Delivery

**This phase is not a complete application — it adds a server-authoritative proof-of-delivery workflow on top of the existing courier delivery flow.**

- Closed a real gap: before this phase, `courier_update_delivery_status()` allowed `en_route_to_dropoff → delivered` directly, with no proof required at all. That transition was **removed** from that function; `courier_verify_proof_and_mark_delivered()` is now the sole, atomic path to `delivered`, and it requires ≥1 photo, a signature, and explicit confirmation, all server-verified against persisted rows — never a client-supplied flag.
- Four new RPCs: `courier_create_proof_upload`, `courier_finalize_proof_upload`, `courier_get_delivery_proof_status`, `courier_verify_proof_and_mark_delivered` — same structured-rejection convention established in Phase 4/5 (stable `errorCode`, never a parsed error string for expected outcomes).
- New private Supabase Storage bucket, `delivery-proofs`, with RLS on `storage.objects` mirroring `deliveries` visibility exactly. Every read is a short-lived (5 minute) signed URL — no permanent public link ever exists.
- `proof_files` (existed since Phase 2, unused until now) extended with `mime_type`, `file_size_bytes`, `captured_at`, validation CHECK constraints, and a partial unique index enforcing at most one signature per delivery.
- `deliveries` extended with proof-verification columns: `courier_confirmed`, `recipient_name`, `delivery_notes`, `proof_verified_at`, `proof_verified_by`.
- New components: `PhotoCaptureCard` (camera/gallery capture, compression via `expo-image-manipulator`, retake/preview/upload states), `SignatureCaptureModal` (custom-built on `react-native-svg` + `PanResponder` — not a third-party signature package, for reliable cross-platform/web support), `ProofChecklist`, `ProofReviewSection` (admin/facility read-only review, reused by both).
- Courier delivery detail screen: the `en_route_to_dropoff` stage now renders the full proof-of-delivery flow instead of a simple confirm-modal button; gained pull-to-refresh (previously had none).
- Admin and facility delivery detail screens: added `ProofReviewSection` (photos, signature, confirmation state, recipient name/notes, verified timestamp).
- New event types: `delivery_photo_uploaded`, `recipient_signature_captured`, `proof_of_delivery_verified` (plus a `courier_reassigned` label gap from Phase 5 closed along the way).
- Realtime (Phase 5) required no new subscription code — proof actions write to the same `deliveries`/`delivery_events` tables already in the Realtime publication, so existing subscriptions pick up proof-driven changes automatically.

See the Phase 6 delivery report (conversation record) for full verification results, files changed, security controls, and known limitations.

## Phase 6.1 — Proof of Delivery Production Hardening (current)

**This phase is not a new feature and does not change the Phase 6 business rule** (photo + signature + confirmation, server-verified) — it hardens the existing proof-of-delivery implementation for production use.

- **Multi-photo, properly bounded.** A delivery now supports 1–10 photos (previously technically possible but informally single-photo), enforced both in `courier_finalize_proof_upload` (`PHOTO_LIMIT_REACHED`) and by a new DB trigger (`proof_files_photo_limit`). A courier can remove an already-uploaded photo via the new `courier_remove_proof_photo` RPC — but only before the delivery is verified; no delete path exists after that, for any role.
- **Photo/signature metadata.** `proof_files` gained `width`, `height`, `orientation`, `image_hash`. Width/height/hash are client-supplied and bounds/format-validated server-side (Postgres can't independently decode an image); orientation is the one field genuinely derived server-side, computed from width/height. `image_hash` is reserved for a future duplicate-detection feature — none is implemented this phase.
- **Standardized image processing.** `PhotoCaptureCard` now resizes to a ~2048px long edge (never upscaling) and re-encodes at ~85% JPEG quality via `expo-image-manipulator`, which also normalizes EXIF orientation as a side effect of its decode/re-encode pipeline.
- **Signature quality validation, server-enforced.** A signature's stroke count, total path length, and bounding-box diagonal must clear minimum thresholds — checked client-side first for instant feedback (`src/lib/proofMetadata.ts`), then independently re-checked server-side in `courier_finalize_proof_upload` (`SIGNATURE_TOO_SMALL`), which fails closed if the quality inputs are missing entirely.
- **Upload queue.** New `src/lib/proofUploadQueue.ts` (`useUploadQueue` hook), used by `PhotoCaptureCard`: single-concurrency queue with automatic retry (up to 3 attempts, exponential-ish backoff), manual retry after that, cancel-while-queued, and dedup-by-content-hash. Component-scoped, not persisted — no offline mode yet.
- **Pre-completion storage integrity check.** `courier_verify_proof_and_mark_delivered` now re-validates every proof file's Storage object (exists, path belongs to this delivery, MIME/size match) immediately before marking delivered, failing closed (`PROOF_INTEGRITY_FAILED`) rather than trusting the `proof_files` row alone.
- **Retention groundwork.** `proof_files` gained `archived`/`archived_at` columns — reserved for a future archival workflow, not set by any code path yet. Documented recommended future retention policy in `SECURITY_GUIDE.md`. No proof file is ever hard-deleted once a delivery is verified.
- **Admin/facility review upgrades.** `ProofReviewSection` gained a swipeable photo carousel, a full-size tap-to-zoom/download viewer (via `Linking.openURL` on the signed URL — deliberately not a new native file-system/sharing dependency for a review-only affordance), per-photo metadata display (dimensions/size/format), and a "Verified by" name for admin (facility can't resolve this — its RLS can't read another user's profile).
- **Signed URL caching.** `proofStorage.ts`'s `getSignedProofUrl` now caches per storage path in memory for the session, refreshing only within 15 seconds of expiry — avoids redundant Storage requests on re-render or carousel scrolling.
- **Accessibility pass.** `AppButton` (used throughout the app, not just proof screens) gained proper `accessibilityRole`/`accessibilityLabel`/`accessibilityHint`/`accessibilityState`; the signature canvas, proof checklist rows, and recipient name/notes inputs gained explicit labels; text already respected OS font-scaling (no change needed there).
- New migration: `supabase/migrations/0005_proof_hardening.sql`. New dependency: `expo-crypto` (client-side SHA-256 for `image_hash`).

See the Phase 6.1 delivery report (conversation record) for full verification results, files changed, and remaining limitations.
