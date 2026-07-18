# Roadmap — Roots Medical Courier

**Version:** 1.5 (Phase 8 added operations/administration follow-ups; see below)

This reflects what's plausible next, not a commitment. Ordered roughly by how directly each builds on what already exists.

## Near-term (natural extensions of Phase 8)

- **Production readiness** — deployment pipeline, monitoring/observability, performance tuning, CI/CD, offline support, and scaling are the natural next focus now that Phase 8 rounds out product capability. None of this was in scope this phase.
- **An `sla_rules` editor RPC/screen** — thresholds are currently seeded defaults, changeable only via direct SQL Editor access. A small admin-only CRUD RPC + form would close this.
- **SLA and exception notifications** — Phase 8's SLA status and exception reporting are display-only; no notification (push/SMS/email) fires when a delivery goes yellow/red or an exception is reported. This depends on the notification-channel infrastructure already deferred in Phase 7 (see below) — worth doing together.
- **GPS on exceptions** — `exceptions.latitude`/`longitude` exist as a reserved placeholder, never populated by any Phase 8 UI. Needs a location-capture capability this project doesn't have yet (see the GPS/routing entry further down).
- **Richer KPI breakdowns for a real BI integration** — `admin_get_operations_kpis()` was deliberately architected as a single centralized RPC for this reason; a future phase could add per-facility SLA compliance, cost/revenue metrics (once billing exists), or a proper time-series granularity control (currently daily buckets only) on top of it without touching every call site.
- **Facility-side sort/export** — Phase 8 scoped the facility deliveries screen to search only, leaving sort/date-range/export as admin-only. If facility users start asking for it, the admin implementation is a direct template to reuse.

## Near-term (natural extensions of Phase 7.1)

- **Deploy and live-test the `customer-tracking` Edge Function** — everything in Phase 7.1 (the function itself, its CORS/origin handling, the `x-forwarded-for` platform-trust assumption, the advisory-lock concurrency behavior) was code-traced against documented conventions, never executed against a live Supabase project or deployed via the CLI in this session. This should be the very first thing done before relying on it in production — see `ARCHITECTURE.md`'s deployment guide and the Phase 7.1 delivery report.
- **Tune the rate-limit thresholds against real traffic** — every number in `customer_tracking_rate_limit_config()` is an initial, documented-as-untuned default. Revisit once there's real usage data (or at least a soak test) to look at.
- **A minimal admin abuse-monitoring screen** — `admin_get_tracking_abuse_summary()` exists as an RPC but has no UI yet; Phase 7.1 deliberately scoped this down to "a restricted RPC is sufficient," per the brief. A small dashboard card (today's counts by outcome) would be a light follow-up if this becomes operationally useful.
- **Scheduled retention cleanup** — `cleanup_customer_tracking_access_attempts()` exists but isn't wired to anything; needs either a confirmed `pg_cron` setup (see `ARCHITECTURE.md`) or an external scheduler.

## Near-term (natural extensions of Phase 7)

- **Authenticated customer accounts** — Phase 7 deliberately implemented tracking-link access only, since no customer identity table or role exists yet. A real account system would need: a `customers` (or similar) identity table, a way to verifiably link a delivery to a customer (not just an unverified email/phone the client supplies), a new `profile_role` value, and an actual customer dashboard (Active/Completed lists) — all explicitly deferred this phase per the brief's own "don't fake a dashboard" instruction. See `BUSINESS_RULES.md`.
- **Realtime Broadcast Authorization for the tracking screen** — the tracking screen currently polls every 20s instead of using Postgres Changes, because the `anon` role has no RLS-permitted visibility of `deliveries`/`delivery_events` (see `ARCHITECTURE.md`). Supabase Realtime Broadcast (channel-based, not table-RLS-gated) could close this gap with genuine push updates, but requires configuring Realtime Authorization at the project level — worth a dedicated phase to verify and implement correctly rather than assuming it from a migration.
- **Customer-visible proof photos** — `proofAvailable` is a boolean only today. An explicit `customer_proof_visible` policy field (per-delivery or per-facility) was scoped out in Phase 7 pending an actual product decision on whether/which customers should see delivery photos — see `BUSINESS_RULES.md`/`SECURITY_GUIDE.md`.
- **Configurable tracking-link expiry** — currently fixed at 30 days for every link, no override.
- **Notification preferences** — Phase 7's brief allowed scoping this down to "document the model, defer delivery" if infrastructure doesn't exist; no SMS/email/push infrastructure exists in this project at all, so this was deferred in full (not even a preference-storage foundation was built) rather than half-built against a channel that doesn't exist yet.

## Near-term (natural extensions of Phase 6.1)

- **Realtime for facility screens** — Phase 5 only wired courier and admin screens; a facility user watching their own delivery's status currently still relies on focus/pull-to-refresh (including for proof-of-delivery updates added in Phase 6).
- **Configurable proof requirements** — Phase 6 hardcoded one global policy (photo + signature + confirmation, every delivery). Per-facility or per-delivery configurability would need a new column and a branch in `courier_verify_proof_and_mark_delivered` — see `BUSINESS_RULES.md`.
- **Orphaned proof storage object cleanup** — a courier retaking a photo before finalizing, or removing an already-uploaded photo (Phase 6.1's `courier_remove_proof_photo`), leaves the Storage object with nothing referencing it. No cleanup job exists; would need a scheduled Edge Function or a periodic SQL job diffing `storage.objects` against `proof_files`.
- **Duplicate-photo detection** — `proof_files.image_hash` (Phase 6.1) exists specifically for this; no detection logic reads it yet. Would need a decision on scope (warn vs. block) before implementation.
- **Proof archival/retention workflow** — `proof_files.archived`/`archived_at` (Phase 6.1) are schema-ready but unused. Needs an actual retention-window decision (a real compliance review, not a guess — see `SECURITY_GUIDE.md`) and an admin-only, audited archival action before any deletion tooling is built.
- **True pinch-to-zoom and native download** — the Phase 6.1 proof viewer uses tap-to-open-fullscreen (not gesture-based pinch zoom) and downloads via `Linking.openURL` on the signed URL (not `expo-file-system`/`expo-sharing`) — deliberate scope-limiting choices to avoid new dependencies for a review-only affordance. Worth revisiting if admin/facility users report friction.
- **Device-testing the signature-quality thresholds and upload queue** — both were implemented and statically verified this phase but not exercised on real hardware/real network conditions; see `SECURITY_GUIDE.md`.

## Medium-term

- **Real online/offline presence** — Phase 4 explicitly renamed `couriers.active` away from "Online/Offline" because it's an account-enabled flag, not live presence. A genuine version would need a new column (or Supabase Presence, scoped and labeled carefully per the "App session active" pattern Phase 5's spec anticipated but didn't need to build) and should not overload `active`.
- **Push notifications** — Phase 5 explicitly built in-app banners only, by design, deferring push.
- **Invoicing** — `invoices` table exists and is unused; no UI anywhere reads or writes it yet.
- **Payload-based realtime (optimistic updates)** — would require setting `REPLICA IDENTITY FULL` on `deliveries`/`delivery_events` and building a second, careful normalization path alongside the RPC-based one — a real design tradeoff against Phase 5's "refetch, don't merge" simplicity, not a drop-in change.
- **Persisted/offline upload queue** — Phase 6.1's upload queue (`proofUploadQueue.ts`) is in-memory and component-scoped; it smooths over a poor connection while the screen is open but doesn't survive an app restart or true offline/airplane-mode capture. Persisting it (e.g. via a local DB) would be a meaningful scope increase, deliberately deferred.

## Longer-term / needs product definition first

- Live GPS / background location tracking, turn-by-turn navigation, route optimization.
- Courier earnings.
- Customer (facility) chat with dispatch or courier.
- Formal HIPAA compliance verification (current copy is deliberately "HIPAA-aware," not a compliance claim — see the Phase 1 design guide).
- Proof rejection/dispute workflow — a facility or admin flagging submitted proof as inadequate and reopening the delivery. No schema or business rule for this exists yet; Phase 6 deliberately did not build it.
- Facial recognition, ID document capture, or automated image analysis on proof photos — explicitly out of scope per Phase 6's privacy stance, not merely deferred.
- SMS/email/push delivery of tracking links or status updates — no channel infrastructure exists; Phase 7 built the RPC/data layer to be notification-ready in spirit, but sending anything is a separate, undecided-scope phase.
- Live ETA (`estimatedArrivalAt`) for the customer tracking screen — the schema has no ETA field; a real one needs a GPS/routing phase first.

## Known technical debt

- The "active delivery" terminal-status rule (`status NOT IN ('delivered', 'cancelled')`) is duplicated across SQL and TypeScript in three places (see `BUSINESS_RULES.md`) with no compiler-enforced sync — a risk if the enum changes.
- No automated test suite exists for this project as of Phase 6. All verification to date has been `tsc`/`expo-doctor`/`expo export` plus manual/code-traced scenario review. A first test suite (even a small one around the pure status-transition/normalization/proof-validation logic) would be a reasonable investment before the next phase that touches those code paths.
- Realtime's visibility-loss gap (documented in `ARCHITECTURE.md`) is mitigated, not solved. A future phase could close it properly via a targeted Realtime Broadcast message sent by `admin_assign_courier_to_delivery` on reassignment, if/when Supabase's "broadcast from database" feature is confirmed available on the project's tier.
- Signature capture (`react-native-svg` + `toDataURL`) has not been device-tested on physical iOS/Android hardware or verified pixel-for-pixel on web — only statically verified (typecheck, bundle export). Worth a manual pass on real devices before this ships to real couriers.
- The customer tracking link's shareable URL is built via `expo-linking`'s `createURL()`, which produces an `exp://` URL in Expo Go and a proper scheme/origin-based URL in a real build — this project has not yet been deployed to any production web domain, so the actual shareable-link format in real-world use is unverified. Confirm this once the web build has a real hosting target.
- No rate limiting exists on the admin/facility tracking-link management RPCs (`create_delivery_tracking_link`/`regenerate_delivery_tracking_link`) — an authenticated staff account could call them repeatedly with no bound. Phase 7.1 only hardened the anonymous customer-facing endpoint; this remains unaddressed, and is lower severity (the caller is already identified).
- **The `customer-tracking` Edge Function has zero test/type-check coverage (Phase 7.1)** — `supabase/functions/**` is excluded from `tsconfig.json` (Deno's globals don't fit the app's Node-oriented config) and no Deno CLI was available to run `deno check` against it in this session. Its correctness rests entirely on manual review until it's actually run once, live.
- **IP-fingerprint rate limiting affects shared-NAT/proxy users together (Phase 7.1)** — a known, accepted tradeoff of any IP-based scheme, not something this implementation can fix on its own; documented in `SECURITY_GUIDE.md`.
- **`admin_get_operations_kpis()`'s completion-trend query uses `generate_series` over the requested date range (Phase 8)** — fine for the default 30-day window and any reasonable custom range, but an admin picking a multi-year custom range would generate a proportionally large series with no guard rail. Not a correctness issue, a potential performance one at an extreme input.
- **CSV/PDF export has not been exercised on a real native device (Phase 8)** — the `expo-file-system`/`expo-sharing` (CSV) and `expo-print` (PDF) code paths were code-traced against Expo's documented APIs and verified via `expo export --platform web`/`tsc`, not run on physical iOS/Android hardware in this session. Worth a manual pass before relying on it for real courier/dispatch devices.
- **`sla_rules` has no admin-facing editor (Phase 8)** — thresholds are seeded defaults, changeable only via direct SQL Editor access.
- **`audit_log` is not retroactive (Phase 8)** — it records from this phase forward only; nothing from Phases 1–7.1 was reconstructed into it.
