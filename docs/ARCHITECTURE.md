# System Architecture — Roots Medical Courier

**Version:** 1.0 (first written during Phase 5)

## Stack

- **Client:** Expo (React Native) + Expo Router (file-based routing, `app/`), TypeScript, web-exportable via Metro.
- **Backend:** Supabase — Postgres, Auth, Row Level Security, Postgres Functions (RPCs), Realtime (Postgres Changes).
- **State:** No global state library. Screens hold their own state via `useState`/`useRef`; the one app-wide context is `AuthContext` (session/profile/role).

## Directory layout

```
app/                      Expo Router routes (file-based)
  _layout.tsx              Root layout — AuthProvider + Stack.Protected role guards
  index.tsx                Landing / role selection
  auth/login.tsx           Email/password sign-in
  facility/                Facility portal routes
  courier/                 Courier routes (jobs list, job detail, profile)
  admin/                   Admin/dispatch routes
src/
  components/               Shared presentational components (AppScreen, AppCard, Pill, Banner, ConfirmModal, ...)
  context/AuthContext.tsx   Session/profile/role state, signIn/signUp/signOut
  hooks/                    useAuth, useConnectionWarning
  lib/
    supabase.ts             Supabase client
    realtime.ts              Shared Realtime subscription helpers
    adminQueries.ts          Admin-facing Supabase queries/RPC wrappers
    courierQueries.ts        Courier-facing Supabase queries/RPC wrappers
    deliveryQueries.ts        Facility dashboard queries
    deliveryDisplay.ts       Status/urgency label+tone lookup tables, shared "active" status rule
  theme/                    Design tokens (colors, spacing, typography)
  types/db.ts                TypeScript types mirroring the Postgres schema
supabase/
  schema.sql                 Full schema — source of truth for a fresh install
  migrations/                 Incremental, idempotent migrations for existing projects
docs/                       This documentation set
```

## Authentication & route protection

`AuthContext` (`src/context/AuthContext.tsx`) loads the Supabase session, listens for auth state changes, and fetches the caller's `profiles` row. The root layout (`app/_layout.tsx`) uses Expo Router's `Stack.Protected` guard API keyed on `session` and `profile.role` — unauthenticated users can only reach `index`/`auth/login`; each role's route group is only reachable once `role` resolves to a match. A session with no matching `profiles` row hits an explicit "Account Setup Incomplete" screen with sign-out, rather than a silent dead end.

## Data access pattern

Three layers, in increasing order of trust:

1. **Row Level Security (RLS)** — the actual security boundary. Every table has RLS enabled; policies scope rows by the caller's role and identity (`auth.uid()`), via helper functions `auth_role()`, `auth_facility_id()`, `auth_courier_id()`.
2. **Postgres Functions (RPCs)** — used wherever a write needs validation beyond "can this row be touched" (e.g. a courier's status transition must follow a specific state machine) or wherever a read needs a curated, cross-table projection (e.g. courier job list joining `deliveries` + `couriers` + a `delivery_events` subquery). RPCs return structured JSON for *expected* rejections (stable `errorCode`/`success` fields) and let *unexpected* failures propagate as real Postgres/PostgREST errors — client code never parses error message text to decide business logic.
3. **Direct PostgREST queries** (`supabase.from(...)`) — used for straightforward, RLS-sufficient reads (e.g. facility's own delivery list) and for writes where the caller already has full RLS-permitted access with no extra validation needed (e.g. facility creating a delivery request).

`SECURITY DEFINER` is used only where RLS deliberately blocks the direct path and the function needs to re-authorize the caller itself (e.g. `courier_update_delivery_status` — couriers have no direct `UPDATE` grant on `deliveries`). Everywhere else, functions run `SECURITY INVOKER` (the default) — see `DATABASE_API_REFERENCE.md` for the per-function rationale.

## Realtime architecture (Phase 5)

`src/lib/realtime.ts` exposes three purpose-built subscription functions (not one generic "subscribe to anything" helper — see the file's module comment for why):

- `subscribeToCourierDeliveries(onChange, options)` — a courier's own visible deliveries. No client-side filter; relies on the `deliveries_select` RLS policy as the sole scoping mechanism.
- `subscribeToAdminDeliveries(onChange, options)` — all deliveries + delivery_events, for an admin (whose RLS branch is unconditional).
- `subscribeToDeliveryEvents(deliveryId, onChange, options)` — one delivery's row + its timeline, for a detail screen (courier or admin).

Every callback is `() => void` — a "something changed" signal, never a payload. On receiving it, the caller re-runs its existing, already-normalized fetch function (the same one used for initial load/focus-refresh/pull-to-refresh). This is a deliberate choice: it means there is exactly one code path that shapes `deliveries`/`delivery_events` rows into UI-facing types, so realtime can never drift from what a manual refresh would show. Bursts of events are debounced (default 400ms) so one logical transition — which touches both `deliveries` and `delivery_events` — triggers one refetch, not two.

### Known platform limitation: visibility loss is silent

Supabase Realtime (Postgres Changes) evaluates row visibility against the *new* row on INSERT/UPDATE. When a row's RLS-relevant column changes such that it moves *out* of a subscriber's visible set (e.g. a delivery reassigned away from a courier), **no event is delivered to that subscriber** — there is no signal to distinguish "this delivery is no longer yours" from "nothing happened." This is a Supabase/Postgres Changes platform constraint, not an implementation gap.

Mitigation: `subscribeToCourierDeliveries` and `subscribeToDeliveryEvents` accept an optional `reconcileIntervalMs`, which re-runs the reconcile callback on a timer regardless of whether any event arrived. Courier-facing screens pass 45000 (45s); admin screens omit it entirely, since the admin RLS branch (`auth_role() = 'admin'`) is unconditional and never loses visibility of a row it once had. This bounds — but does not eliminate — the staleness window for the one case Postgres Changes structurally can't signal. Focus-refresh and pull-to-refresh remain available as additional fallbacks.

### Connection state UX

`useConnectionWarning` (`src/hooks/useConnectionWarning.ts`) debounces connection drops into a "sustained" signal — a momentary reconnect blip doesn't flash a banner; only a drop lasting >10s does. Reconnection (the channel reaching `SUBSCRIBED` again) always triggers one reconciliation refetch via the same `onChange` callback used for ordinary invalidation.

## Design system

Dark, premium clinical-logistics visual language: deep navy/charcoal backgrounds, cream text, slate-blue panels, maroon/burgundy accent. Shared primitives (`AppScreen`, `AppText`, `AppButton`, `AppCard`, `Pill`, `ConfirmModal`, `Banner`, `ScreenHeader`, `DeliverySummaryRow`, `EventTimeline`) live in `src/components/`, styled via tokens in `src/theme/`. Phase 5 reused these throughout rather than introducing new visual patterns.
