# Automated Test Strategy — Beta Readiness

**Type:** Recommendation only. **No test code has been written.** No test framework has been installed or configured. Confirmed by direct check: no `.eslintrc`/test config, no `*.test.ts(x)` files outside `node_modules`, no test script in `package.json`, anywhere in this repository as of `phase-8-debug` (commit `6736a35`). This has been true throughout this project's entire history — every fix across the Phase 8 regression arc and RC-1/RC-1.1 was validated manually (`tsc`, `expo-doctor`, `expo export`, and, where available, live device testing by the developer), never by an automated test asserting the fix stays fixed.

## Why this matters now, specifically

This isn't an abstract "best practice" recommendation. This project already has a concrete, on-the-record incident that automated tests would very plausibly have caught: the Phase 8 permission regression (`docs/PHASE_8_REGRESSION_REPORT.md`) shipped, went undetected through code review, and was only found later during live testing — a `SECURITY DEFINER`/grant mismatch that broke courier assignment and availability entirely. A unit test asserting "assigning a courier via the RPC succeeds and writes an audit_log row" (even one exercised against a local/test Postgres instance, not full end-to-end) would have failed immediately at the point the regression was introduced, rather than surfacing later as a live-testing finding. The recommendations below are prioritized with that specific failure mode in mind, not a generic testing pyramid.

## Recommended framework — smallest appropriate setup

This is an Expo Router + TypeScript + React Native (0.81) + Supabase project with no existing test infrastructure. Recommend:

- **Jest** via `jest-expo` (Expo's own preset — handles the Expo/React Native transform configuration that a generic Jest setup would otherwise require hand-tuning) for unit and component tests.
- **React Native Testing Library** (`@testing-library/react-native`) for component tests — user-facing-behavior-oriented queries (matches this codebase's already-good practice of accessible labels/roles on interactive elements, e.g. `AppButton`'s `accessibilityLabel`/`accessibilityRole`, which a testing-library query can target directly).
- **No end-to-end framework yet** (Detox/Maestro) — see §4. Recommend deferring until after unit/component/integration coverage exists and the app has at least one real device-tested release, since E2E setup for a bare Expo-managed project has real friction (native build requirements) that isn't worth paying before there's a smaller test suite validating the higher-value logic first.

This is deliberately the smallest viable choice — not a recommendation to introduce Cypress, Playwright, Detox, or a monorepo-wide test orchestration tool at this stage. `jest-expo` is also what most existing Expo Router documentation and starter templates assume, minimizing setup-friction risk.

## Test categories

### 1. Unit tests — highest priority, smallest effort-to-value ratio

Pure functions with no React/native dependency, directly testable with plain Jest, no rendering required:

- `src/lib/deliveryDisplay.ts` — `ACTIVE_DELIVERY_STATUSES` and the status/urgency label+tone lookup tables. This is the exact logic `docs/BUSINESS_RULES.md` flags as "duplicated across SQL and TypeScript in three places... no compiler-enforced sync" — a test here is cheap insurance against exactly the drift that document already warns about.
- `src/lib/proofMetadata.ts` — signature quality thresholds (`isSignatureQualityAcceptable`), image hashing. Directly parallels server-side validation in `courier_finalize_proof_upload` — a test asserting the client-side pre-check's thresholds match the documented server-side values (stroke count, path length, bounding-box diagonal) would catch future drift between the two independently-maintained implementations.
- `src/lib/deliveryDisplay.ts`'s `courierNextAction` mapping and any other pure status-transition-shape logic.
- `src/lib/exportUtils.ts`'s CSV/HTML-table builders (`buildCsv`, `buildHtmlTable`) — pure string-building functions, easy to assert against fixed input/output pairs, currently only verified by `expo export` succeeding to bundle, never by asserting actual output correctness.

### 2. Component tests

Render-and-interact tests using React Native Testing Library, mocking the Supabase client layer (not a real network call):

- `src/components/AppButton.tsx` — disabled/loading state rendering, `onPress` firing (or not) based on `disabled`.
- `src/components/ConfirmModal.tsx`/`ExceptionReportModal.tsx` — form validation before submit is enabled (e.g. `ExceptionReportModal`'s "Other" exception type requiring ≥10 characters, mirrored from `courier_report_exception`'s server-side check).
- `app/auth/login.tsx` — submit button disabled while a request is in flight (guards the double-submit risk noted in the earlier production UX audit).

### 3. Integration tests

Exercising a query/mutation wrapper function (`src/lib/*Queries.ts`) against a mocked or local Supabase client, asserting the wrapper correctly maps RPC responses (including structured `errorCode` rejections) into the shape the UI expects — this is exactly the layer where the Phase 8 regression's symptom (`permission denied` surfaced as an unstructured `error`, not a structured `errorCode`) would show up in a test assertion. Recommend, in priority order (see §5's prioritization for the full reasoning):

1. `src/context/AuthContext.tsx` — `signIn`/`signUp`/`signOut`, and specifically the profile-fetch-failure-vs-no-profile-exists distinction the earlier production UX audit flagged as currently conflated.
2. `src/lib/adminQueries.ts` — `assignCourierToDelivery`, `cancelDelivery`, `resolveException` — the exact three RPCs at the center of the Phase 8 regression.
3. `src/lib/courierQueries.ts` — `updateCourierDeliveryStatus`, `courierSetAvailability`, `verifyProofAndMarkDelivered` — status-transition and proof-completion logic.
4. `src/lib/customerTrackingQueries.ts` — `fetchDeliveryTracking`'s error-code handling (rate-limited/invalid/revoked/expired all need to map to the correct UI state, not just "an error occurred").

A local or ephemeral Postgres instance with the project's actual schema/RPCs applied (via `supabase/schema.sql`) would let these integration tests exercise the *real* RPC logic, not just a hand-mocked stand-in — this is the closest automated equivalent to what live-tested the Phase 8 fixes, and would be the single highest-value addition to this project's safety net given the concrete incident history. This requires more setup investment (a test-database strategy) than the mocked-client version and should be scoped as its own decision once the mocked-client tests exist and prove the approach.

### 4. End-to-end tests — lowest priority for Beta Readiness specifically

Not recommended to start yet, for reasons stated in the framework section above. When revisited (post-Beta), the highest-value E2E scenarios would be the full cross-role workflows this project's manual regression testing has already exercised by hand: admin assigns → courier accepts/picks-up/delivers with proof → admin/facility see the completed record; courier reports an exception → admin resolves it; anonymous tracking-link visitor sees status update through to delivery.

## Prioritization — by workflow, as requested

In order of what a regression would cost if it shipped silently, matching this project's own incident history and current business-criticality:

1. **Authentication** — every other workflow depends on this being correct; the Phase 8 regression pattern (a permission/authorization gap invisible until live-tested) is exactly the class of bug auth logic is most sensitive to.
2. **Assignments** — the literal subject of the one regression this project has actually shipped and had to fix. Highest-confidence priority given direct precedent.
3. **Deliveries** (status transitions, proof-of-delivery completion) — the core business logic; `courier_verify_proof_and_mark_delivered` is explicitly documented as "the only path to delivered," making it a natural, well-bounded, high-value unit/integration target.
4. **Courier workflow** (availability, job list) — second most recently regression-affected area (the `0011` inactive-courier-availability-gate fix), still fresh enough to be a natural test target while the logic is well-understood.
5. **Admin workflow** (cancellation, exception resolution, KPIs) — lower urgency than assignment specifically, but shares the same RPC-wrapper pattern and would benefit from the same integration-test approach once it exists.
6. **Tracking** — already the most defensively-written and independently-audited part of the codebase (per the earlier production UX audit's own finding, "the most defensively-written screen in the app"); still worth covering, but reasonably lower risk than the above given that existing scrutiny.

## What this document does not do

No test code, no test configuration file, no `package.json` script, and no new dependency was added while producing this document. This is a recommendation for you to approve before any of it is implemented.
