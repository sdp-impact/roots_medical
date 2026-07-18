# Phase History — Roots Medical Courier

**Version:** 1.5 (Phase 8 added below; Phases 1–4 reconstructed retroactively from their implementation and prior delivery reports).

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

## Phase 6.1 — Proof of Delivery Production Hardening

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

## Phase 7 — Customer Experience, Live Tracking, and Delivery Visibility

**This phase is not the complete application** — it adds a secure, read-only customer-facing tracking experience on top of the existing delivery/courier/proof infrastructure from Phases 1–6.1.

- **Access model decision:** this schema has no customer identity table or customer role, so — per the Phase 7 brief's own instruction not to fake a dashboard when accounts aren't supported — this phase implements **secure tracking-link access only**, not authenticated customer accounts. See `BUSINESS_RULES.md`.
- New table `delivery_tracking_links`: one row per issued link, storing only a SHA-256 hash of a 256-bit random token (never the raw token), `revoked`/`revoked_at`/`revoked_by`, a fixed 30-day `expires_at`, and access telemetry (`last_accessed_at`, `access_count`). At most one active link per delivery (partial unique index) — regenerating atomically revokes the old one and issues a new one.
- Four new RPCs: `create_delivery_tracking_link`/`revoke_delivery_tracking_link`/`regenerate_delivery_tracking_link` (admin/facility, `SECURITY INVOKER`, relying on new RLS policies) and `customer_get_delivery_tracking` (**the only `anon`-granted RPC in the project**, `SECURITY DEFINER`, parameterized solely by the opaque token).
- `customer_get_delivery_tracking` returns a curated, fixed-shape projection — reference (derived from the link's own id, never the delivery's UUID), status, city/state-only pickup/dropoff summary, scheduled/delivered timestamps, courier **first name only**, a customer-safe-filtered timeline, a `proofAvailable` boolean (no photo/signature URLs — deliberately deferred, see below), and a recipient confirmation name (only once delivered).
- New public route `app/track/[token].tsx`, registered outside every `Stack.Protected` guard in `app/_layout.tsx` — the only route in the app reachable with no session at all. Sets `noindex`/`no-referrer` meta via `expo-router/head`.
- New component `TrackingLinkManager` (`src/components/`), added to both the admin and facility delivery-detail screens: create/revoke/regenerate with confirmation modals, status display, and a one-time-reveal-and-copy flow for the raw token (via `expo-linking`'s `createURL()` + `expo-clipboard`) — the token is never recoverable after that screen visit ends.
- **No customer-visible proof photos or signature this phase** — the brief's own fallback for when a full visibility-policy field isn't yet justified by a real product requirement. `proofAvailable` is a boolean only; a future phase could add an explicit visibility-policy field if photo visibility is actually wanted.
- **No Postgres Changes realtime for the tracking screen** — a deliberate, documented decision, not an oversight: the `anon` role has no RLS-permitted visibility of `deliveries`/`delivery_events` (by design, and broadening that was explicitly out of scope), so a Postgres Changes subscription as `anon` would silently receive nothing. The screen instead polls the same curated RPC every 20 seconds while focused, with pull-to-refresh as the manual fallback. See `ARCHITECTURE.md` for the two alternatives considered and rejected (broadening RLS; Realtime Broadcast Authorization, deferred to `ROADMAP.md`).
- New dependencies: `expo-clipboard` (copy-to-clipboard for the tracking link).
- New documentation: `docs/CUSTOMER_GUIDE.md`.

See the Phase 7 delivery report (conversation record) for full verification results, files changed, security controls, and known limitations.

## Phase 7.1 — Customer Tracking Abuse Protection and Rate-Limit Hardening

**This phase is not a new feature and does not change any Phase 7 customer-visible field, privacy rule, token format, expiry, or revocation behavior.** It hardens the one public entry point Phase 7 introduced.

- **The Phase 7 public RPC (`customer_get_delivery_tracking`) is revoked from `anon` and `authenticated` entirely.** There is now no anon-reachable database object of any kind in this project — the public tracking page reaches the database exclusively through a new Edge Function.
- **First Edge Function in the project: `supabase/functions/customer-tracking`** (Deno). Validates the request, derives an HMAC-SHA256 IP fingerprint (never the raw IP — the secret and the IP both stay inside the function, never touching Postgres), and calls a new `service_role`-only database function. Also the first `supabase/config.toml` and first use of `service_role` anywhere in this project.
- **New database function `customer_get_delivery_tracking_internal`** — the sole remaining path to a tracking lookup. Takes a Postgres advisory lock on the IP fingerprint to serialize concurrent requests (closing a check-then-act race), applies a rate-limit gate (lockout → escalating cooldown → IP volume → token volume, all thresholds centralized in `customer_tracking_rate_limit_config()`) before ever attempting the lookup, and logs every outcome — allowed or blocked.
- **New table `customer_tracking_access_attempts`** — RLS enabled with **zero policies**, for any role including admin. Stores an HMAC IP fingerprint (never a raw IP) and a token hash (never a raw token), never recipient names/addresses/medical information. The strictest-locked-down table in the schema.
- **Escalating, always-temporary response to abuse:** 2s/4s/8s cooldowns for repeated failures, then a 5min/15min/1hr-tiered temporary lockout (by repeat-offense count in 24h) — never unbounded, never permanent. A default 20-second poll never trips any of these limits; that was a deliberate constraint on the threshold values.
- **Uniform rejection shape for invalid/revoked/expired tokens** (same HTTP status, same JSON envelope) to prevent a prober from learning anything from response structure/timing — while preserving Phase 7's distinct, helpful copy for a caller who already holds a real token (see `BUSINESS_RULES.md` for how these two goals are reconciled).
- **Client changes:** `customerTrackingQueries.ts` now calls the Edge Function via plain `fetch()` (not `supabase-js`'s RPC helper) so the `Retry-After` header is directly readable. `app/track/[token].tsx`'s polling is no longer a fixed `setInterval` — it's adaptive (resets on success, honors `Retry-After` exactly on a 429, exponential-backs-off on unexpected failures, stops entirely on a terminal invalid/revoked/expired outcome, and pauses while the tab is hidden or the screen unfocused).
- **New restricted admin visibility:** `admin_get_tracking_abuse_summary()` — aggregate counts only (never raw rows, IP fingerprints, or tokens).
- **Retention function added, not scheduled:** `cleanup_customer_tracking_access_attempts()` exists but isn't wired to `pg_cron` — availability can't be assumed; see `ARCHITECTURE.md` for how to schedule it manually if available.
- New dependency: none (no new npm packages — the Edge Function uses Deno's built-ins and `npm:@supabase/supabase-js@2` via a Deno-native import specifier, not a project `package.json` dependency).

See the Phase 7.1 delivery report (conversation record) for full verification results, files changed, security controls, and known limitations — including that the Edge Function itself was code-traced only, never deployed or executed against a live Supabase project in this session.

## Phase 8 — Operations & Administration (current)

**This phase is not a new application, and does not redesign or weaken anything from Phases 1–7.1** — it adds ten operational/administrative subsystems on top of the existing delivery/courier/proof/tracking infrastructure: exception reporting, delivery cancellation, delivery reassignment, courier availability, an expanded operational dashboard, search/filter/sort, CSV/PDF export, KPI reporting, an audit log, and SLA monitoring.

- **Exception reporting, now live.** `exceptions` (schema-only since Phase 2) is now used: `courier_report_exception()` lets a courier flag a structured exception (type, required notes, optional photo) at any active delivery stage, setting `deliveries.status = 'exception'` and snapshotting the prior status for correct resumption. `admin_resolve_exception()` is the only way (besides cancellation) a delivery leaves that state, resuming it at one of the four in-flight courier statuses — never directly to `delivered`.
- **Delivery cancellation, admin-only.** `admin_cancel_delivery()` requires a reason, is blocked once a delivery is `delivered`/`cancelled`, and is terminal — no RPC un-cancels a delivery. `deliveries` gained `cancellation_reason`/`cancelled_by`/`cancelled_at`.
- **Reassignment with an optional reason.** `admin_assign_courier_to_delivery()` (Phase 5) gained a `p_reason` parameter — the Phase 5 2-argument signature was explicitly dropped first (the same overload trap fixed in Phase 6.1 for `courier_finalize_proof_upload`), not left reachable as a second, unaudited path.
- **Courier availability.** New `couriers.availability_status` (`available`/`busy`/`offline`/`break`), deliberately separate from Phase 4's `active` (account-enabled). `busy` is always computed (`recompute_courier_availability()`, an internal helper called after every RPC that changes a courier's active-delivery count), never set directly. A courier self-services between `available`/`break` (`courier_set_availability`); only admin can set `offline` or override to any state (`admin_set_courier_availability`).
- **Expanded operational dashboard.** `admin_get_operations_kpis()` — a single centralized reporting RPC — powers new KPI cards (cancelled/exception-rate/avg-delivery/avg-pickup-delay/on-time-rate/courier-utilization/availability-breakdown) and four charts (completion trend, deliveries by hour, exceptions by type, courier workload), built on `react-native-svg` (`SimpleBarChart`/`SimpleDualBarChart`) rather than a new charting dependency.
- **Search/filter/sort.** Client-side over already-fetched data on both the admin deliveries list (search, status filter, date-range incl. custom range, five sort modes) and the facility deliveries list (search only, matching the brief's "admin/facility screens" scope with facility intentionally left simpler — no export/SLA/sort, which are admin-only capabilities).
- **CSV/PDF export.** `src/lib/exportUtils.ts` — entirely client-side, operating on whatever's currently filtered/sorted on screen. Every export embeds its applied filters, generation timestamp, and exporting user. CSV: `Blob`+`<a download>` on web, `expo-file-system`+`expo-sharing` (both new dependencies... `expo-sharing` new, `expo-file-system` already present) on native. PDF: `expo-print`'s native print pipeline (new dependency) — every target platform's print dialog includes "Save as PDF," so no dedicated PDF-generation library was added.
- **Audit log.** New `audit_log` table — general-purpose and admin-only, distinct from the delivery-specific `delivery_events`. Admin-only `SELECT` RLS (a legitimate admin-facing feature, unlike Phase 7.1's zero-policy access log); every write goes through `write_audit_log()` (`SECURITY DEFINER`, not directly callable). New `app/admin/audit-log.tsx` screen: filter, search, CSV export. Coverage starts from this phase forward — Phase 1–7.1 actions were not retroactively instrumented.
- **SLA monitoring.** New `sla_rules` table (seeded per-urgency thresholds, admin-only `SELECT`, no editor RPC yet) and `admin_get_sla_overview()` — green/yellow/red status per active delivery, shown on the admin dashboard, deliveries list, and delivery detail screen. Monitoring/display only this phase — no automatic escalation or notification.
- **`log_user_login()`** — a best-effort audit entry on every successful sign-in (`AuthContext.signIn`), never blocking sign-in on its own failure.
- New Storage bucket `delivery-exception-photos`, private, RLS mirroring the same three-way visibility rule as `delivery-proofs` — kept separate since an exception photo has different lifecycle expectations than proof-of-delivery evidence.
- New migration: `supabase/migrations/0008_operations_administration.sql`. New dependencies: `expo-print`, `expo-sharing`.

See the Phase 8 delivery report (conversation record) for full verification results, files changed, and remaining limitations.
