# System Architecture — Roots Medical Courier

**Version:** 1.5 (Phase 8 adds operations/administration architecture, below)

## Stack

- **Client:** Expo (React Native) + Expo Router (file-based routing, `app/`), TypeScript, web-exportable via Metro.
- **Backend:** Supabase — Postgres, Auth, Row Level Security, Postgres Functions (RPCs), Realtime (Postgres Changes).
- **State:** No global state library. Screens hold their own state via `useState`/`useRef`; the one app-wide context is `AuthContext` (session/profile/role).

## Directory layout

```
app/                      Expo Router routes (file-based)
  _layout.tsx              Root layout — AuthProvider + Stack.Protected role guards, plus the one always-public route (Phase 7)
  index.tsx                Landing / role selection
  auth/login.tsx           Email/password sign-in
  facility/                Facility portal routes
  courier/                 Courier routes (jobs list, job detail, profile)
  admin/                   Admin/dispatch routes
  track/[token].tsx        Public, unauthenticated customer tracking screen (Phase 7)
src/
  components/               Shared presentational components (AppScreen, AppCard, Pill, Banner, ConfirmModal, ...)
  context/AuthContext.tsx   Session/profile/role state, signIn/signUp/signOut
  hooks/                    useAuth, useConnectionWarning
  lib/
    supabase.ts             Supabase client
    realtime.ts              Shared Realtime subscription helpers (courier/admin/facility — not used by the customer route, see below)
    adminQueries.ts          Admin-facing Supabase queries/RPC wrappers
    courierQueries.ts        Courier-facing Supabase queries/RPC wrappers (incl. proof-of-delivery, Phase 6/6.1)
    proofStorage.ts           Supabase Storage upload/signed-URL helpers, with in-memory URL caching (Phase 6/6.1)
    proofMetadata.ts          Client-side image hashing + signature quality metrics (Phase 6.1)
    proofUploadQueue.ts       Component-scoped upload queue: retry/backoff/cancel/dedupe (Phase 6.1)
    deliveryQueries.ts        Facility dashboard queries
    deliveryDisplay.ts       Status/urgency label+tone lookup tables, shared "active" status rule
    customerTrackingQueries.ts  Edge-Function-calling tracking client + customer-facing label maps (Phase 7, 7.1)
    trackingLinkQueries.ts      Admin/facility tracking-link create/revoke/regenerate wrappers (Phase 7)
    exportUtils.ts              Client-side CSV/HTML-table builders + platform-aware CSV save/share and PDF print (Phase 8)
  components/
    ExceptionReportModal.tsx    Courier exception-report flow (type/notes/optional photo) (Phase 8)
    SimpleBarChart.tsx          Minimal react-native-svg bar/dual-bar chart, no new charting dependency (Phase 8)
  theme/                    Design tokens (colors, spacing, typography)
  types/db.ts                TypeScript types mirroring the Postgres schema
supabase/
  schema.sql                 Full schema — source of truth for a fresh install
  migrations/                 Incremental, idempotent migrations for existing projects
  functions/customer-tracking/index.ts  Edge Function gateway for the public tracking endpoint (Phase 7.1, Deno)
  config.toml                 Supabase CLI config — currently only sets verify_jwt=false for customer-tracking (Phase 7.1)
docs/                       This documentation set
```

`app/admin/audit-log.tsx` (Phase 8) is a new admin-only route, registered in `app/admin/_layout.tsx` alongside `index`/`deliveries`/`couriers`/`delivery/[id]`.

Note: `supabase/functions/**` is excluded from the app's own `tsconfig.json` (see that file) — it's a separate Deno runtime with its own globals (`Deno.serve`, `Deno.env`, `npm:` import specifiers) that the project's Node-oriented `tsc` can't and shouldn't type-check. It has no local Deno-based verification available in this project either (no `deno.json`, no CLI installed in this environment) — see the Phase 7.1 delivery report for what was and wasn't actually verified.

## Authentication & route protection

`AuthContext` (`src/context/AuthContext.tsx`) loads the Supabase session, listens for auth state changes, and fetches the caller's `profiles` row. The root layout (`app/_layout.tsx`) uses Expo Router's `Stack.Protected` guard API keyed on `session` and `profile.role` — unauthenticated users can only reach `index`/`auth/login`; each role's route group is only reachable once `role` resolves to a match. A session with no matching `profiles` row hits an explicit "Account Setup Incomplete" screen with sign-out, rather than a silent dead end.

**One exception (Phase 7):** `track/[token]` is registered as a plain `Stack.Screen`, outside every `Stack.Protected` block — it never checks `session`/`role` at all. This is intentional: the screen must be reachable by a recipient with no account and no session whatsoever. Its authorization is entirely server-side, via the opaque token in the URL — see "Customer tracking architecture" below.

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

Dark, premium clinical-logistics visual language: deep navy/charcoal backgrounds, cream text, slate-blue panels, maroon/burgundy accent. Shared primitives (`AppScreen`, `AppText`, `AppButton`, `AppCard`, `Pill`, `ConfirmModal`, `Banner`, `ScreenHeader`, `DeliverySummaryRow`, `EventTimeline`) live in `src/components/`, styled via tokens in `src/theme/`. Phase 5 reused these throughout rather than introducing new visual patterns. Phase 6 added `PhotoCaptureCard`, `SignatureCaptureModal`, `ProofChecklist`, `ProofReviewSection` on top of the same primitives.

## Storage architecture (Phase 6)

Proof-of-delivery files (photos, signatures) live in a **private** Supabase Storage bucket, `delivery-proofs`. Nothing about it is public:

- Path convention: `{deliveryId}/{proofType}/{uuid}.{ext}` — never a recipient name, phone number, or address.
- RLS on `storage.objects` mirrors `deliveries` visibility exactly: a courier can `INSERT` only under their own assigned delivery's folder; `SELECT` (which signed-URL generation depends on) is scoped to admin (all), facility (own facility), or courier (own assigned delivery) — the same three-way rule as `deliveries_select`.
- Every read is a **signed URL**, generated on demand, expiring in 5 minutes (`getSignedProofUrl` in `src/lib/proofStorage.ts`). No permanent public URL is ever stored in the database — `proof_files.storage_path` is a private object key, meaningless without a valid signed URL or an authenticated, authorized session.

### Upload flow (why two RPCs, not one)

1. **`courier_create_proof_upload`** — validates the courier owns the delivery, the delivery is in the one status where proof capture is meaningful (`en_route_to_dropoff`), and the proposed MIME type/file size are acceptable. Returns an authorized path; does not touch storage or the database.
2. Client uploads directly to Storage via the Supabase JS SDK, under the caller's own authenticated session — governed by the `storage.objects` RLS policy above, not by anything the RPC said.
3. **`courier_finalize_proof_upload`** — re-validates everything `create` did, **and** confirms the object actually exists in `storage.objects` at that exact path (a path that was never uploaded to is rejected as `UPLOAD_NOT_FOUND`, not trusted), then writes the `proof_files` row and a `delivery_events` row atomically.

Splitting into two calls (rather than one "upload and record" RPC) is necessary because the actual file transfer has to happen directly between the client and Supabase Storage — a Postgres function cannot receive a multipart upload. The two RPCs are the authorization bookends around that unavoidable direct transfer, and `finalize`'s existence check is what prevents a client from "finalizing" a path it only claims to have uploaded to.

### Signature capture implementation

`SignatureCaptureModal` draws with `react-native-svg` (`Path` + `PanResponder`), not a third-party signature package — the common WebView-based signature libraries don't reliably support Expo's web target, and this app is web-exportable (verified throughout every phase via `expo export --platform web`). Export uses `react-native-svg`'s `Svg.toDataURL()`, implemented on both native and web builds of the library. This was not device-tested on physical hardware — see the Phase 6 delivery report's live-tested-vs-code-traced breakdown.

### Documented limitation: orphaned storage objects

If a courier retakes a photo before tapping "Use Photo" (i.e. captures, then captures again without finalizing the first), the first upload's authorized path is simply abandoned — no `proof_files` row ever references it, so nothing in the app tries to display it, but the object itself remains in Storage. There is no cleanup job. This is a deliberate scope boundary (see `ROADMAP.md`), not an oversight; it does not create a security or correctness issue, only unused storage. The same is true of a photo removed via `courier_remove_proof_photo` (Phase 6.1) — the row is deleted, the object is not.

## Image processing standard (Phase 6.1)

Every captured/selected delivery photo is normalized client-side in `PhotoCaptureCard` before upload, via `expo-image-manipulator`:

- Resized so the long edge is ≈2048px, preserving aspect ratio — never upscaled if the source is already smaller.
- Re-encoded as JPEG at ~85% quality.
- `manipulateAsync` always decodes/re-encodes (even with an empty actions list), which as a side effect normalizes EXIF orientation and strips most EXIF metadata, including GPS if present — the same documented behavior noted in `SECURITY_GUIDE.md` since Phase 6.

The resulting width/height (from the manipulator's own output, not the original asset) and a client-computed SHA-256 hash (`src/lib/proofMetadata.ts`, over the base64-encoded output — see that file's comment on why this isn't a hash of the raw binary) are sent to `courier_finalize_proof_upload` as optional metadata. `orientation` is not sent by the client at all; it's computed server-side from width/height, since that's the one field Postgres can derive on its own without an image-decoding capability.

## Upload queue (Phase 6.1)

`src/lib/proofUploadQueue.ts` (`useUploadQueue` hook) is a small, **component-scoped** queue — not a global singleton, not persisted to disk — instantiated fresh by `PhotoCaptureCard` each time a delivery detail screen mounts. Design choices, and why:

- **Single concurrency.** Only one photo uploads at a time; additional captures wait their turn. Deliberate for a courier likely on a weak cellular connection — parallel uploads would make every one of them more likely to time out, not fewer.
- **Automatic retry with backoff.** A failed upload retries automatically up to 3 times, with increasing delay (1.5s / 4s / 9s) between attempts, before surfacing as `failed` with a manual retry control.
- **Cancel is scoped to not-yet-uploading tasks.** A task still `queued` or `retrying` can be cancelled outright; a task `uploading` cannot — this queue does not implement request abortion mid-flight, since there's no way to un-consume server-side effects of an in-flight `createProofUpload`/`uploadProofFile` call cleanly, and the window is short.
- **Dedup by content hash.** `enqueue` is keyed by the photo's `image_hash` (falling back to its local URI if hashing failed); a second enqueue with the same key while a non-failed task already exists for it is a no-op — guards against an accidental double-tap producing two uploads of the same photo.
- **No offline queue.** Nothing here is persisted across an app restart or a genuine offline period — see `ROADMAP.md`'s "offline mode" entry, still not implemented.

## Signed URL caching (Phase 6.1)

`getSignedProofUrl` (`src/lib/proofStorage.ts`) caches URLs in an in-memory `Map`, keyed by storage path, for the lifetime of the JS session. A cache hit costs nothing; a miss — or an entry within 15 seconds of its 5-minute expiry — makes exactly one Storage request and refreshes the cache. No eviction policy exists because a delivery has at most 11 proof files (10 photos + 1 signature), so the cache can never grow unbounded within realistic usage. This avoids re-requesting a signed URL on every re-render of a review screen or every frame of scrolling a photo carousel.

## Retention (Phase 6.1)

Proof files are never hard-deleted by the application once a delivery has been verified (`courier_verify_proof_and_mark_delivered` succeeded) — see `BUSINESS_RULES.md`. `proof_files.archived`/`archived_at` exist in the schema for a future archival workflow but are not set by any code path today. See `SECURITY_GUIDE.md` for the recommended future retention policy.

## Operations & administration architecture (Phase 8)

### Availability as a computed, not stored-and-trusted, value

`couriers.availability_status` (`available`/`busy`/`offline`/`break`) is deliberately kept separate from `couriers.active` (Phase 4, account-enabled) — conflating them was rejected because "is this account allowed to work at all" and "is this courier currently taking jobs" are genuinely different questions with different owners (admin sets the former; both admin and the courier themselves influence the latter).

`busy` specifically is never trusted as client-supplied or admin-set state that then persists independent of reality — `recompute_courier_availability(p_courier_id)` (an internal `SECURITY DEFINER` helper, not directly callable by any client) re-derives it from the courier's actual active-delivery count every time an RPC changes that count (assign/reassign, report/resolve exception, cancel). This mirrors the same philosophy as `orientation` in `proof_files` (Phase 6.1) or `deliveryReference` in customer tracking (Phase 7): a handful of fields in this schema are always computed server-side from other data, never accepted as an independent input, specifically to prevent them from drifting out of sync with the state they're supposed to reflect.

### Reporting via one centralized RPC, not scattered aggregate queries

`admin_get_operations_kpis()` computes every dashboard KPI, chart series, and export's underlying numbers in a single `SECURITY DEFINER` function, rather than each screen running its own aggregate query. This was a deliberate architectural choice for a phase explicitly asked to be "architected for future BI integration" — a future phase adding a proper BI/reporting pipeline has one function to extend or wrap, not a dozen ad hoc queries scattered across dashboard/export/report screens to keep in sync.

### Charts: reusing `react-native-svg`, not a new dependency

`SimpleBarChart`/`SimpleDualBarChart` (`src/components/SimpleBarChart.tsx`) are custom-built on `react-native-svg` — already a project dependency since Phase 6's signature capture, and already verified to work across native and web (`expo export --platform web`). A full charting library was deliberately not added; the four chart types this phase needs (deliveries by hour, exceptions by type, courier workload, completion trend) are all expressible as a simple bar or dual-bar chart, so the incremental complexity of a real charting dependency wasn't justified.

### Export: client-side only, two new lightweight dependencies

CSV and PDF export (`src/lib/exportUtils.ts`) both operate entirely on data the client has already fetched — there is no export RPC, and nothing server-side is aware an export is happening. Two new Expo-standard dependencies were added: `expo-print` (PDF, via the platform's native print pipeline — `Print.printAsync({ html })` opens the OS print dialog, whose "Save as PDF" destination exists on every platform this app targets, avoiding a dedicated PDF-generation library) and `expo-sharing` (native CSV save, since iOS/Android have no direct filesystem "download" concept the way a browser does — `expo-file-system` writes the file to the app's cache directory, then `expo-sharing.shareAsync` opens the OS share sheet). On web, CSV export uses a `Blob` + temporary `<a download>` instead of either of those.

### Audit log: a second, broader-scope log alongside `delivery_events`, not a replacement for it

`audit_log` (Phase 8) and `delivery_events` (Phase 2 onward) intentionally coexist rather than one replacing the other. `delivery_events` remains delivery-scoped and visible to any party on that delivery (facility/courier/admin, per existing RLS) — it's the chain-of-custody record a facility or courier reads on a delivery's own timeline. `audit_log` is broader (covers logins and availability changes, which have no "delivery" to attach to) and strictly admin-only. A Phase 8 action that affects a specific delivery (cancel, reassign, exception report/resolve) writes to **both** — `delivery_events` for the parties who need to see it in context, `audit_log` for the admin-facing cross-cutting trail.

## Customer tracking architecture (Phase 7)

### Why tracking-link access, not authenticated customer accounts

This schema has no customer/contact identity table and no customer role. Building one would mean inventing an identity system with no existing product requirement behind it — the Phase 7 brief explicitly says not to fake a dashboard if accounts aren't supported. So Phase 7 implements **secure tracking-link access only**: a recipient opens `/track/[token]`, and the token itself — not a login — is the entire authorization credential. See `BUSINESS_RULES.md` for the full access-model rationale and `ROADMAP.md` for authenticated customer accounts as a documented future option.

### The tracking lookup function — direct anon access removed in Phase 7.1

`customer_get_delivery_tracking(p_token text)` (Phase 7) was originally the only function in the project granted to the `anon` Postgres role. **As of Phase 7.1, that grant is revoked** — see "Customer tracking abuse protection (Phase 7.1)" below for the replacement gateway. The function's core logic (hash the token, look it up, return a curated projection or a structured rejection) is preserved, just moved into `customer_get_delivery_tracking_internal`, reachable only by `service_role`. Every other table and function in the schema remains exactly as inaccessible to an unauthenticated caller as before Phase 7 — no `anon` policy was ever added to `deliveries`, `delivery_events`, `proof_files`, `delivery_tracking_links`, or the new `customer_tracking_access_attempts` table.

The lookup itself, unchanged since Phase 7:
- hashes the incoming token (SHA-256) and looks it up against `delivery_tracking_links.token_hash` — the raw token is never stored, only its hash, so a database read alone (e.g. a backup, a support query) can never recover a usable token;
- returns a structured rejection (`INVALID_TOKEN`, `REVOKED`, `EXPIRED`) for an unusable token, never raising, never differentiating "no such token" from "malformed token" (both `INVALID_TOKEN`);
- on success, returns a curated, fixed-shape projection — never a raw `deliveries` row, never a raw `delivery_events` row. See `SECURITY_GUIDE.md` for the exact exclusion list.

### Tracking-link lifecycle

`delivery_tracking_links` (Phase 7 migration `0006_customer_tracking.sql`) stores one row per issued link: `token_hash`, `revoked`/`revoked_at`/`revoked_by`, `expires_at` (30 days from issuance, set server-side), `created_by`, `last_accessed_at`/`access_count`. A partial unique index (`delivery_tracking_links_one_active_per_delivery`, `where not revoked`) enforces at most one active link per delivery. Three admin/facility RPCs manage the lifecycle — `create_delivery_tracking_link`, `revoke_delivery_tracking_link`, `regenerate_delivery_tracking_link` — all `SECURITY INVOKER`, relying on RLS policies that already scope admin (all) / facility (own facility) exactly the way every other admin/facility write in this app does. No privilege escalation is used where the caller's own rights already suffice — see `DATABASE_API_REFERENCE.md` for full signatures.

The raw token is returned to the caller **exactly once**, in the create/regenerate response, and is never recoverable afterward — `TrackingLinkManager` (`src/components/TrackingLinkManager.tsx`) holds it only in local component state for the duration of that screen visit, builds the shareable URL via `expo-linking`'s `createURL()`, and offers a copy-to-clipboard action (`expo-clipboard`). Reloading the screen or navigating away and back shows only the link's *status* (via a direct, RLS-scoped `SELECT` on `delivery_tracking_links` — no RPC needed for that read), never the token again.

### Why polling, not Postgres Changes realtime

Phase 5's Realtime infrasture (`src/lib/realtime.ts`) is deliberately **not** reused for the customer tracking screen. Postgres Changes delivers events by evaluating each connected client's own RLS-permitted visibility — and the `anon` role has zero RLS-permitted visibility of `deliveries`/`delivery_events` by design (see above). A Postgres Changes subscription opened as `anon` would establish successfully but silently receive **no events, ever** — worse than no realtime at all, since it would look like it's working. Two ways to close this gap were considered and rejected for this phase:

1. **Broaden `deliveries`/`delivery_events` RLS to allow `anon`, scoped by token** — explicitly forbidden by the Phase 7 brief ("no broad anon SELECT policy... added to deliveries, delivery_events, or proof_files") and a meaningfully larger trust surface than a single narrow RPC.
2. **Supabase Realtime Broadcast** (channel-based pub/sub, not gated by table RLS) — technically viable, but requires configuring Realtime Authorization at the Supabase project level, which cannot be safely assumed, configured, or verified from a migration alone. Getting this wrong silently (the same class of mistake as the `storage.objects` ownership issue encountered earlier in this project) was judged a worse outcome than being explicit about the limitation.

Instead, `app/track/[token].tsx` polls the tracking endpoint on an **adaptive** timer while the screen is focused (native) and the browser tab is visible (web) — pull-to-refresh remains the always-available manual fallback, the same "realtime is an enhancement, refresh is the fallback of record" principle from Phase 5. Phase 7.1 made the polling itself adaptive rather than a fixed `setInterval` — see "Adaptive polling" under the Phase 7.1 section below. Supabase Realtime Broadcast Authorization is still documented in `ROADMAP.md` as the concrete path to true push-based updates for this screen in a future phase.

### SEO and privacy hardening

`app/track/[token].tsx` renders `<meta name="robots" content="noindex, nofollow, noarchive">` and `<meta name="referrer" content="no-referrer">` via `expo-router/head` (react-helmet-async under the hood; a no-op on native, applied to the actual HTML `<head>` on web). No raw error is ever shown to a tracking-link visitor — `fetchDeliveryTracking()` (`src/lib/customerTrackingQueries.ts`) separates expected outcomes (`errorCode`) from unexpected ones (`error`, logged via `console.warn` for diagnosis only, never rendered) exactly like every other query module in the app; as of Phase 7.1, this includes the Edge Function's own HTTP-level errors (429/500/503), not just database-shaped ones.

## Customer tracking abuse protection (Phase 7.1)

Phase 7 shipped the tracking-link feature; Phase 7.1 hardens its one public entry point against automated guessing, scraping, and excessive requests, without changing any Phase 7 customer-visible behavior.

### Why an Edge Function, not a hardened RPC alone

Rate limiting and abuse detection need somewhere to run *before* touching the database — otherwise every "rejected" request is still a full database round trip, and there is no place to do IP-address handling (extracting/normalizing a client IP is an HTTP-layer concern; Postgres functions have no access to request headers at all). A Supabase Edge Function is the natural fit: it sits between the public internet and the database, has access to the raw HTTP request (headers, method, body), and can hold a `service_role` key that never reaches the client. This is the **first Edge Function in this project** — every prior phase's backend logic lived entirely in Postgres (RPCs, RLS), managed through the Supabase Dashboard's SQL Editor rather than the Supabase CLI. Introducing one is a genuinely new piece of infrastructure, not an incremental change to an existing pattern — see "What's new here" below.

### Request flow

```
Public tracking page (app/track/[token].tsx)
  │  fetch() — POST { token } — plain fetch, not supabase-js's functions.invoke,
  │  so the Retry-After header and exact HTTP status are directly readable.
  ▼
Edge Function: supabase/functions/customer-tracking
  │  1. Reject non-POST, wrong Content-Type, oversized body.
  │  2. Validate token format (64 lowercase hex chars) before any DB call.
  │  3. Extract client IP from x-forwarded-for/x-real-ip (platform-set headers).
  │  4. HMAC-SHA256(TRACKING_IP_HMAC_SECRET, normalized IP) -> ip fingerprint.
  │     The raw IP and the secret both stay inside this function; neither
  │     is ever sent to Postgres.
  │  5. Call customer_get_delivery_tracking_internal() using a service-role
  │     client (the only credential that can reach that function at all).
  ▼
Postgres: customer_get_delivery_tracking_internal() [SECURITY DEFINER]
  │  1. pg_advisory_xact_lock on the IP fingerprint — serializes concurrent
  │     requests from the same fingerprint for the rest of this call.
  │  2. Rate-limit gate (lockout -> cooldown -> IP volume -> token volume),
  │     checked BEFORE any token lookup. A blocked request is logged and
  │     rejected here — it never reaches the lookup below.
  │  3. Token lookup (unchanged from Phase 7): hash -> delivery_tracking_links
  │     -> deliveries -> curated projection.
  │  4. log_customer_tracking_attempt() — every outcome, allowed or blocked,
  │     is recorded exactly once.
  ▼
Edge Function maps the structured jsonb result to an HTTP response
  │  200 (success) / 404 (invalid/revoked/expired, uniform shape) /
  │  429 (rate limited/locked, with Retry-After) / 400 (malformed) /
  │  503 (the database call itself failed — fails closed, never returns
  │  tracking data on an error)
  ▼
Public tracking page renders the result / schedules its next poll
```

### What's new here

- **First Edge Function, first CLI-managed artifact.** `supabase/functions/customer-tracking/index.ts` (Deno) and `supabase/config.toml` (sets `verify_jwt = false` for this function, since the tracking page has no session at all) are new categories of file for this project — see the deployment guide below.
- **First and only `service_role` usage.** Every prior SECURITY DEFINER function in this schema is reached via `anon`/`authenticated` grants and RLS; `customer_get_delivery_tracking_internal`, `log_customer_tracking_attempt`, and `cleanup_customer_tracking_access_attempts` are reachable only by `service_role`, which only the Edge Function's server-side runtime ever holds.
- **First table with zero RLS policies.** `customer_tracking_access_attempts` has RLS enabled but no policies at all, for any role — stricter than every other table in the schema, including ones only admin can touch. Every access goes through a `SECURITY DEFINER` function.

### IP fingerprinting — deliberately not a plain hash

The `ip_fingerprint` stored in `customer_tracking_access_attempts` is `HMAC-SHA256(TRACKING_IP_HMAC_SECRET, normalizeIp(rawIp))`, computed inside the Edge Function using the Web Crypto API (`crypto.subtle`). Two things this is not:
- **Not the raw IP.** Never sent to or stored in Postgres.
- **Not an unsalted/unkeyed hash of the IP.** IPv4's address space is only 2^32 — small enough that an attacker with database read access could simply hash every possible IP and build a reverse lookup table in seconds. An HMAC keyed by a secret that never touches Postgres closes that off entirely; reversing it requires the secret, not just compute.

IPv6 addresses are reduced to their first four hextets (a /64 prefix) before hashing, so routine address rotation from IPv6 privacy extensions doesn't make every request from the same device look like a new, unrelated client.

**Platform-trust assumption, documented:** the Edge Function reads `x-forwarded-for`/`x-real-ip` and trusts the *first* value as the client's IP. This is safe specifically because Supabase's Edge Runtime sets this header itself at the platform edge, before a request ever reaches this function's code — a client cannot simply send its own `x-forwarded-for` header and have it trusted, since the platform overwrites/sets it. The known limitation: a client behind a shared NAT/corporate proxy that the platform itself sees as the origin will share a fingerprint with other unrelated users behind that same NAT/proxy — an accepted tradeoff of any IP-based scheme, not specific to this implementation.

### Adaptive polling (Phase 7.1)

`app/track/[token].tsx` no longer uses a fixed `setInterval`. Each completed request schedules the next one via `setTimeout`, with the delay chosen from that request's own outcome:
- **Success** → resets to the 20-second base interval.
- **`RATE_LIMITED`** → schedules exactly at the server's `Retry-After` value, never sooner — the client never guesses at a cooldown length the server already told it.
- **A terminal outcome** (`INVALID_TOKEN`/`REVOKED`/`EXPIRED`) → stops polling entirely. There's nothing to gain from re-checking a permanently dead link.
- **A genuinely unexpected failure** (network/HTTP 500/503) → exponential backoff, doubling each time, capped at 5 minutes — so a transient outage can't turn into a request storm the moment it clears.

Polling additionally pauses while the screen is unfocused (`useFocusEffect`, native) or the browser tab is hidden (a `visibilitychange` listener, web-only, no-ops on native since there's no `document`), and resumes with an immediate check when it becomes active again. A manual pull-to-refresh always resets the backoff state and checks immediately, regardless of what's currently scheduled. The `isFetchingRef` guard from Phase 7 still prevents two overlapping requests if the focus/visibility/interval triggers happen to fire close together.

### Operational visibility and retention

`admin_get_tracking_abuse_summary(p_since)` gives admin an aggregate-only view (counts by outcome, unique fingerprint count, over a time window) — never raw rows, IP fingerprints, or token hashes. `cleanup_customer_tracking_access_attempts()` deletes `success` rows older than 30 days and everything else older than 90 days, but **is not scheduled by any migration** — this project has never assumed `pg_cron` is enabled, and Phase 7.1 doesn't start now. If your project has `pg_cron` enabled, schedule it yourself:

```sql
-- Run manually in the SQL Editor, only after confirming pg_cron is enabled:
select * from pg_extension where extname = 'pg_cron';

-- If that returns a row:
select cron.schedule(
  'cleanup-customer-tracking-access-attempts',
  '0 3 * * *',
  $$select cleanup_customer_tracking_access_attempts();$$
);
```
Otherwise, run `select cleanup_customer_tracking_access_attempts();` manually on whatever cadence you prefer, or wire it into an external scheduler (a cron-triggered Edge Function, a CI job, etc.).

### Edge Function deployment guide

This project has no prior Supabase CLI usage — schema changes have always been applied via the Dashboard's SQL Editor. Deploying `customer-tracking` requires the CLI once, for this one function.

**Required environment variables** (set as Edge Function secrets — never committed to the repository):

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Your project's API URL. Same value as `EXPO_PUBLIC_SUPABASE_URL` in `.env`. |
| `SUPABASE_SERVICE_ROLE_KEY` | From Project Settings → API. **Never** exposed to the client — this is what lets the function call `customer_get_delivery_tracking_internal`. |
| `TRACKING_IP_HMAC_SECRET` | A high-entropy random secret, used only to compute IP fingerprints. Generate one with `openssl rand -hex 32` (or equivalent). Not a Supabase-issued value — you generate this yourself. |
| `ALLOWED_TRACKING_ORIGINS` | Comma-separated list of origins allowed to call this function (CORS), e.g. `https://track.example.com`. Set to `*` only for local development — never in production. Left unset, no origin is allowed (fails closed on misconfiguration, not open). |

**Local development:**
```bash
supabase functions serve customer-tracking --env-file supabase/functions/.env.local
```
(Create `supabase/functions/.env.local` with the variables above — it's git-ignored; never commit it. For local dev, `ALLOWED_TRACKING_ORIGINS` can include your Expo dev server's origin, e.g. `http://localhost:8081`, or be set to `*`.)

**Deploy to production:**
```bash
supabase login
supabase link --project-ref <your-project-ref>
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<value> TRACKING_IP_HMAC_SECRET=<value> ALLOWED_TRACKING_ORIGINS=<your production origin(s)>
supabase functions deploy customer-tracking
```
(`SUPABASE_URL` is set automatically by the platform for deployed functions — you only need to set it yourself for local `functions serve`.)

**Verify it's live:**
```bash
curl -i -X POST "https://<project-ref>.supabase.co/functions/v1/customer-tracking" \
  -H "Content-Type: application/json" \
  -H "apikey: <your anon key>" \
  -d '{"token":"0000000000000000000000000000000000000000000000000000000000000"}'
```
A malformed/nonexistent token should return `404` with `{"success":false,"errorCode":"INVALID_TOKEN"}` — that confirms the function is reachable and talking to the database, without needing a real tracking link.

**Rotating `TRACKING_IP_HMAC_SECRET`:** rotating it changes every subsequently-computed fingerprint, silently resetting all in-flight rate-limit/cooldown/lockout state (existing log rows remain, just keyed under the old secret's fingerprints, which will simply age out per the retention policy above). There's no coordination required beyond `supabase secrets set` + redeploy — no data migration needed, since fingerprints are never joined against anything outside `customer_tracking_access_attempts` itself.

**Inspecting logs without exposing tokens:** `supabase functions logs customer-tracking` shows this function's `console.error` output — by design, none of it ever includes a raw token (verified by grep across the function source; see the Phase 7.1 delivery report). For structured abuse data, use `admin_get_tracking_abuse_summary()` from the app (or the SQL Editor) rather than raw function logs.

**Known platform limitations, stated plainly:** this deployment guide, the `curl` verification command, and the exact behavior of `x-forwarded-for` on Supabase's Edge Runtime have not been exercised against a live, deployed project in this session — no Supabase CLI or live project link was available. Everything above is written from Supabase's documented Edge Function conventions and cross-checked against this project's actual code, not executed. Treat this section as code-traced/best-effort until someone runs it once against a real project — see the Phase 7.1 delivery report's live-tested-vs-code-traced breakdown.
