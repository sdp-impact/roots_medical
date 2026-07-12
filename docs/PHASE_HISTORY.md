# Phase History — Roots Medical Courier

**Version:** 1.0 (first written during Phase 5; Phases 1–4 reconstructed retroactively from their implementation and prior delivery reports).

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

## Phase 5 — Real-Time Dispatch & Live Operations (current)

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

See the Phase 5 delivery report (conversation record) for full verification results, files changed, and known limitations.
