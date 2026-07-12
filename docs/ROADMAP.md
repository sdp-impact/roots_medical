# Roadmap — Roots Medical Courier

**Version:** 1.0 (first written during Phase 5)

This reflects what's plausible next, not a commitment. Ordered roughly by how directly each builds on what already exists.

## Near-term (natural extensions of Phase 5)

- **Courier exception reporting** — `exceptions` table already exists in the schema and is unused. Needs an RPC (`courier_report_exception`?) and a UI entry point on the delivery detail screen.
- **Proof of delivery** — `proof_files` table already exists and is unused. Needs Supabase Storage bucket + policies, an upload flow at the `delivered` transition, and display on both courier and admin/facility delivery detail.
- **Admin cancellation** — currently no UI path to cancel a delivery, though the schema/status enum supports `cancelled`.
- **Realtime for facility screens** — Phase 5 only wired courier and admin screens; a facility user watching their own delivery's status currently still relies on focus/pull-to-refresh.

## Medium-term

- **Real online/offline presence** — Phase 4 explicitly renamed `couriers.active` away from "Online/Offline" because it's an account-enabled flag, not live presence. A genuine version would need a new column (or Supabase Presence, scoped and labeled carefully per the "App session active" pattern Phase 5's spec anticipated but didn't need to build) and should not overload `active`.
- **Push notifications** — Phase 5 explicitly built in-app banners only, by design, deferring push.
- **Invoicing** — `invoices` table exists and is unused; no UI anywhere reads or writes it yet.
- **Payload-based realtime (optimistic updates)** — would require setting `REPLICA IDENTITY FULL` on `deliveries`/`delivery_events` and building a second, careful normalization path alongside the RPC-based one — a real design tradeoff against Phase 5's "refetch, don't merge" simplicity, not a drop-in change.

## Longer-term / needs product definition first

- Live GPS / background location tracking, turn-by-turn navigation, route optimization.
- Courier earnings.
- Customer (facility) chat with dispatch or courier.
- Formal HIPAA compliance verification (current copy is deliberately "HIPAA-aware," not a compliance claim — see the Phase 1 design guide).

## Known technical debt

- The "active delivery" terminal-status rule (`status NOT IN ('delivered', 'cancelled')`) is duplicated across SQL and TypeScript in three places (see `BUSINESS_RULES.md`) with no compiler-enforced sync — a risk if the enum changes.
- No automated test suite exists for this project as of Phase 5. All verification to date has been `tsc`/`expo-doctor`/`expo export` plus manual/code-traced scenario review. A first test suite (even a small one around the pure status-transition/normalization logic) would be a reasonable investment before the next phase that touches those code paths.
- Realtime's visibility-loss gap (documented in `ARCHITECTURE.md`) is mitigated, not solved. A future phase could close it properly via a targeted Realtime Broadcast message sent by `admin_assign_courier_to_delivery` on reassignment, if/when Supabase's "broadcast from database" feature is confirmed available on the project's tier.
