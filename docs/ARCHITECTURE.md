# System Architecture — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 adds the upload queue, signed-URL caching, and image-processing standard, below)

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
    courierQueries.ts        Courier-facing Supabase queries/RPC wrappers (incl. proof-of-delivery, Phase 6/6.1)
    proofStorage.ts           Supabase Storage upload/signed-URL helpers, with in-memory URL caching (Phase 6/6.1)
    proofMetadata.ts          Client-side image hashing + signature quality metrics (Phase 6.1)
    proofUploadQueue.ts       Component-scoped upload queue: retry/backoff/cancel/dedupe (Phase 6.1)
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
