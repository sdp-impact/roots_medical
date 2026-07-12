# Roadmap — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 hardened proof of delivery for production; see below)

This reflects what's plausible next, not a commitment. Ordered roughly by how directly each builds on what already exists.

## Near-term (natural extensions of Phase 6.1)

- **Courier exception reporting** — `exceptions` table already exists in the schema and is unused. Needs an RPC (`courier_report_exception`?) and a UI entry point on the delivery detail screen.
- **Admin cancellation** — currently no UI path to cancel a delivery, though the schema/status enum supports `cancelled`.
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

## Known technical debt

- The "active delivery" terminal-status rule (`status NOT IN ('delivered', 'cancelled')`) is duplicated across SQL and TypeScript in three places (see `BUSINESS_RULES.md`) with no compiler-enforced sync — a risk if the enum changes.
- No automated test suite exists for this project as of Phase 6. All verification to date has been `tsc`/`expo-doctor`/`expo export` plus manual/code-traced scenario review. A first test suite (even a small one around the pure status-transition/normalization/proof-validation logic) would be a reasonable investment before the next phase that touches those code paths.
- Realtime's visibility-loss gap (documented in `ARCHITECTURE.md`) is mitigated, not solved. A future phase could close it properly via a targeted Realtime Broadcast message sent by `admin_assign_courier_to_delivery` on reassignment, if/when Supabase's "broadcast from database" feature is confirmed available on the project's tier.
- Signature capture (`react-native-svg` + `toDataURL`) has not been device-tested on physical iOS/Android hardware or verified pixel-for-pixel on web — only statically verified (typecheck, bundle export). Worth a manual pass on real devices before this ships to real couriers.
