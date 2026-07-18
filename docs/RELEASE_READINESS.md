# Release Readiness — RC-1 (Production Hardening)

**Status:** RC-1 in progress. Two shared-scope fixes applied and code-validated (static tooling only — no Android/iOS device or emulator was available in this session). One critical, same-class bug confirmed on 6 additional screens, **not yet fixed** — see "Confirmed but not yet fixed" below. This document is the single source of truth for what is and isn't production-ready right now; do not treat the Phase 8 regression arc's closure as implying the app overall is release-ready — they are different milestones.

## What RC-1 is

Not a feature-development phase. A polish/reliability/UX/deployment-readiness pass following the Phase 8 regression-fix arc (see `docs/PHASE_8_REGRESSION_REPORT.md`, CLOSED as of commits `3b410c2`/`64f8e91`/`d4a64c5`). This document covers everything since that closure.

---

## 1. Completed this pass

### 1a. Admin scrolling fix (declared RC-1 scope, complete)

| File | Change |
|---|---|
| `src/components/AppScreen.tsx` | The `scroll={false}` branch's content wrapper now carries `flex: 1` (merged onto the existing padded `View` rather than adding a new wrapper). Previously it had no `flex: 1`, so it sized to its own content instead of the available viewport — any inner `FlatList`/`ScrollView` never became height-bounded and never actually scrolled. The `scroll={true}` branch is untouched. |
| `app/admin/deliveries.tsx` | Delivery list converted from `ScrollView` + `.map()` to `FlatList` (`style={{flex:1}}`, `contentContainerStyle` with `paddingBottom: insets.bottom + spacing.md` via `useSafeAreaInsets()`). Search/filter/date-range/sort/export controls remain outside the list, unchanged. `RefreshControl`, navigation, and all query/filter/sort logic unchanged. |
| `app/admin/audit-log.tsx` | Same conversion, same pattern. Filter inputs/export button remain outside the list, unchanged. Query logic/permissions unchanged. |

**Root cause (both the `AppScreen` gap and the missing `FlatList`/`style={{flex:1}}` on each screen) verified by direct code reading, not assumption** — confirmed by re-reading all three files end-to-end in this session; matches the analysis and fix already reviewed and approved by you in the prior session turn.

### 1b. ConfirmModal safe-area fix (shared-component exception, new this pass)

| File | Change |
|---|---|
| `src/components/ConfirmModal.tsx` | Added `useSafeAreaInsets()`; the bottom sheet's `paddingBottom` is now `insets.bottom + spacing.xl` instead of a flat `spacing.xl`. |

**Root cause:** React Native's `Modal` component portals outside `AppScreen`'s `SafeAreaView` — it never inherits that safe-area handling. `ConfirmModal`'s sheet slides up from the bottom (`justifyContent: 'flex-end'`) with a fixed `padding: spacing.xl` and no inset awareness, so its action buttons (used for sign-out, delivery cancellation, exception resolution, tracking-link revoke/regenerate, and more — it's used app-wide) could sit flush against or under the home indicator / Android gesture bar. This is the same bug class as the `AppScreen` fix, confirmed independently by both my own reading and the dedicated audit agent. Fixing it here is a genuine shared-component fix that cascades automatically to every screen using `ConfirmModal`, without touching those screens — the one case in this pass that qualified under the "confirmed shared-component fix" exception to the "don't modify unrelated screens" rule.

---

## 2. Confirmed but NOT yet fixed — same-class scrolling/overlap bug on 6 more screens

**This is the single most important finding in this audit.** The dedicated shared-layout audit confirmed, by deterministic React Native flexbox analysis (not device-dependent speculation), that the following screens have the **identical bug shape** just fixed in `admin/deliveries.tsx`/`admin/audit-log.tsx`: `AppScreen scroll={false}` + an inner `ScrollView` with `contentContainerStyle` but **no `style={{flex:1}}` of its own**. The `AppScreen.tsx` fix alone does not resolve these — each one independently needs its own `FlatList`/`style={{flex:1}}` treatment, exactly like the two screens already fixed. Per your explicit scope instruction ("do not modify unrelated screens unless a confirmed shared-component fix automatically affects them"), these are **out of this RC-1 diff** — fixing them requires touching each screen individually, which is not what "shared-component fix" means.

| Screen | File:line | User impact if shipped as-is |
|---|---|---|
| Public customer tracking | `app/track/[token].tsx:255` | Anonymous recipients on a long delivery timeline can't scroll to see the end of it, and the timeline's last entries may render under the system nav — this is the one **anonymous, unauthenticated, public-facing** route in the app. |
| Admin dashboard | `app/admin/index.tsx:145` | Recent-activity list may be unreachable/cut off. |
| Courier Jobs list | `app/courier/index.tsx:245` | A courier with several active/completed jobs can't scroll to the bottom of their own job list. |
| Facility deliveries list | `app/facility/deliveries.tsx:107` | Same defect as the admin list, for facility users. |
| Courier job detail | `app/courier/jobs/[deliveryId].tsx:445` | The screen a courier uses to capture proof-of-delivery (photos, signature, confirmation) — if the "Verify & Mark Delivered" action or last photo thumbnail sits below the fold, this could block task completion, not just be a visual nuisance. |
| Admin delivery detail | `app/admin/delivery/[id].tsx:351` | Assign/cancel/resolve-exception actions could be unreachable if they render near the bottom of a long timeline. |

**Recommendation:** treat this as the next immediate task, not a "someday" backlog item — it's the same severity bug you originally reported for Admin All Deliveries, confirmed to exist in 6 more places, one of which (courier job detail) gates actual delivery completion and one of which (public tracking) is customer-facing with no authentication wall. I have not fixed these because they fall outside the file list you approved for this pass; say the word and I'll take the same, by-now-proven pattern to all six in a follow-up commit.

### 2b. Same-class gap: modal bottom-sheet safe-area padding, 3 more components

Also confirmed (same reasoning as `ConfirmModal.tsx`, not yet applied): `src/components/ExceptionReportModal.tsx:251-257`, `src/components/SignatureCaptureModal.tsx:174-180`, `src/components/ProofReviewSection.tsx:437-442`, and the two modal sheets inside `app/admin/delivery/[id].tsx:668-673`. I fixed `ConfirmModal.tsx` because it's the simplest case (text + buttons, lowest regression risk); these four involve camera/canvas/photo-carousel UI and I judged them a more invasive change to make without your explicit sign-off in this pass. Same fix pattern applies (`useSafeAreaInsets()`, additive bottom padding) — low complexity, but I'm flagging rather than assuming.

### 2c. Confirmed functional bug (not just cosmetic): unscrollable modal content

`src/components/ExceptionReportModal.tsx:178,256` and `app/admin/delivery/[id].tsx:534,671` — modal sheets use `maxHeight` percentages but neither the sheet nor its inner `ScrollView` has `flex:1`, so content can overflow the sheet **unscrollably** (not just misaligned with the safe area — genuinely unreachable). Not fixed this pass, same reasoning as 2b.

---

## 3. Production UX audit — confirmed findings, not fixed

Per your scope rule, none of these were fixed (they're all in screens outside the 3-file RC-1 list and are not shared-component fixes). Reviewed workflow-by-workflow, file:line cited, all independently verified by reading the actual code:

**Authentication**
- `src/context/AuthContext.tsx:77-97` vs `:60-69` — duplicate profile fetch on every login (`signIn()` calls `fetchProfile()` directly, and the `onAuthStateChange` listener fires for the same event and calls it again).
- `app/_layout.tsx:46` — "Sign Out" button on the no-profile screen has no loading/disabled state; rapid double-tap can fire `signOut()` twice.
- `app/auth/login.tsx:33-53` — no unmount guard on `handleSignIn`, unlike courier/admin screens.
- `src/context/AuthContext.tsx:38-42` — a transient network error while fetching the profile is indistinguishable from "no profile exists"; user sees "Account Setup Incomplete" either way.

**Facility workflow**
- `app/facility/index.tsx`, `app/facility/deliveries.tsx` — mount-only load, no `useFocusEffect`/realtime; a newly created delivery doesn't appear without a manual pull-to-refresh.
- `app/facility/delivery/[id].tsx:59-61` — no realtime subscription at all (unlike the equivalent admin/courier detail screens) and no `RefreshControl`; a courier's later status change is invisible until the screen is closed and reopened.
- None of the three facility screens use the `isMountedRef` guard pattern used elsewhere in the app for the same unmount-race risk.
- `app/facility/new-delivery.tsx:170-173` — a `delivery_events` insert failure after a successful delivery insert is only `console.warn`'d, never shown to the user.

**Courier workflow**
- `app/courier/profile.tsx:92-99` — `loadAvailability` never reads `result.error`; a failed fetch silently shows nothing, no retry, unlike the adjacent Status card.
- Everything else (status transitions, proof upload, verify-and-deliver, empty states, race guards): reviewed, no issue found.

**Admin workflow**
- `app/admin/deliveries.tsx:188-206`, `app/admin/delivery/[id].tsx:167-191` — `fetchSlaOverview()`'s error is never checked; a failed SLA fetch makes SLA pills silently disappear with no indication, while the sibling deliveries-fetch error is properly surfaced.
- `app/admin/couriers.tsx` — `handleSetAvailability` failure only `console.warn`'s (no visible error); mount-only load with no `useFocusEffect`, no realtime, and no `RefreshControl` at all — the one admin list screen with none of those; also the one `load()` with no `isFetchingRef`/`isMountedRef` guard.
- `app/admin/audit-log.tsx` — `load()`/`handleSearch` have no in-flight guard and "Apply Filters" has no `loading` state; rapid taps can produce out-of-order results.

**Tracking workflow**
- Reviewed in full: loading, empty state, error-code-to-copy mapping, adaptive polling with backoff, focus/visibility pause, race guards — no issue found. Explicitly the most defensively-written screen in the app per the audit.

**Role routing**
- Reviewed: `Stack.Protected` guards are correctly scoped. No issue found.

---

## 4. Performance audit — confirmed findings, not fixed

- `app/facility/deliveries.tsx` — the one screen combining an **unbounded query (no `.limit()`)** with `ScrollView` + `.map()` (not `FlatList`). This is the single performance finding I'd call a real, if not yet urgent, risk — everywhere else either has a server-side limit or is naturally bounded.
- `app/admin/couriers.tsx`, `app/courier/index.tsx` — also `ScrollView`+`.map()` rather than `FlatList`, but on naturally small/bounded collections (courier roster, one courier's own jobs) — low risk.
- `src/components/DeliverySummaryRow.tsx` is not wrapped in `React.memo`; `onPress` is a fresh closure per render in `admin/deliveries.tsx`. Real, but explicitly a **future-scale** concern, not a demonstrated bottleneck at current data volumes — a complete fix would also need the caller's `renderItem`/`onPress` memoized together, which is a larger change than "wrap in memo" alone. Not applied — no confirmed bottleneck to justify it yet, per your "optimize only confirmed bottlenecks" instruction.
- The "duplicate fetch on realtime subscribe" pattern flagged by two independent audit passes (`admin/deliveries.tsx`, `admin/index.tsx`, `courier/index.tsx`, `admin/delivery/[id].tsx`) was investigated directly against `src/lib/realtime.ts` and `docs/ARCHITECTURE.md`: it's **intentional** reconciliation-on-connect behavior, documented since Phase 5, not a bug. Not changed.
- `app/admin/audit-log.tsx`, `app/track/[token].tsx`, `app/admin/index.tsx`'s bounded lists: reviewed, no significant issue.

---

## 5. Static iOS compatibility audit

**No iOS simulator or physical device was available in this session. Nothing below was tested on iOS — this is static code analysis only.**

**Confirmed from code (platform-independent facts, not requiring a device to verify):**
- Exactly one `Platform.OS` branch in the whole app (`src/lib/exportUtils.ts:99`, web vs. native CSV export) — no Android-only code path with a missing iOS equivalent.
- Zero `KeyboardAvoidingView` usage anywhere in the app.
- `StatusBar` is set once, globally, in `AppScreen.tsx` — no per-screen override exists or is needed today.
- No Android-only API (`BackHandler`, `ToastAndroid`, `PermissionsAndroid`, etc.) used anywhere.
- A handful of hard-coded pixel constants (signature canvas height, chart height, photo carousel dimensions) — cosmetic-consistency tech debt, not a functional risk.

**Potential iOS risks — require physical-device validation, not treated as confirmed bugs:**
- **Keyboard overlap.** With zero `KeyboardAvoidingView` usage, iOS (which has no OS-level input-resize behavior equivalent to Android's `windowSoftInputMode="adjustResize"`) relies entirely on RN's native scroll-to-focused-input behavior inside a properly flex-bound `ScrollView`. Several of the TextInputs most likely to be covered by the keyboard (recipient name/notes in `courier/jobs/[deliveryId].tsx:561,573`; fields inside `ExceptionReportModal`; the courier-picker search in `admin/delivery/[id].tsx`) sit inside the very `ScrollView`s flagged in section 2 as missing `flex:1` — meaning this risk is partly downstream of the same unfixed bug, not fully independent. The search inputs in the two already-fixed screens (`deliveries.tsx`/`audit-log.tsx`) are near the top of the screen — low risk there specifically.
- **Signature-canvas edge gesture conflict.** `SignatureCaptureModal.tsx`'s drawing surface is inset only `spacing.xl` (24px) from the sheet edge — within iOS's system edge-swipe-back recognition zone (~20-30pt) on a push-navigated screen. Whether RN's `Modal` presentation actually suppresses the underlying screen's edge-pan recognizer cannot be determined from code alone.
- Font scaling, text truncation, and modal presentation-style differences (iOS sheet vs. Android bottom-sheet conventions) were not independently exercised — no code-level red flag was found, but this category inherently requires visual/device verification, not just a grep.

**Do not read any of the above as "iOS was tested."** It was not. Every item above is a code-reading exercise; "confirmed" means "confirmed present in the source," not "confirmed to misbehave on an actual iPhone."

---

## 6. Android validation status

Two distinct bodies of work, with two distinct validation states — do not conflate them:

- **Phase 8 regression arc (migrations `0009`/`0010`/`0011`, already committed and CLOSED)** — live-validated by you against a real Supabase project, reached via the Android app. Full detail in `docs/PHASE_8_REGRESSION_REPORT.md`. This remains accurate and unaffected by this RC-1 pass.
- **RC-1 work (this document — the scrolling fix and `ConfirmModal` fix)** — **not yet run on Android by anyone, in this session.** No emulator or physical Android device is available to this agent in this environment. Only static validation was performed (below). Actual on-device Android smoke testing (login, admin deliveries scroll, audit log scroll, courier availability, assignment, reassignment, completion, tracking, logout/login) is **still required from you** before this is considered Android-verified, exactly as it was for the Phase 8 arc.

---

## 7. iOS validation status

**Not performed. Not claimed as performed.** No iOS simulator or physical device is available to this agent in this session, and none has been reported by you for this RC-1 work either. Section 5 above is the entirety of iOS coverage to date: static code analysis only.

---

## 8. Validation actually run this pass

- `npx tsc --noEmit` — clean.
- `npx expo-doctor` — 17/18 (the one failure is the same pre-existing, unrelated `expo` `54.0.35`→`54.0.36` patch-version drift noted throughout this project's history — not introduced by this pass).
- `npx expo export --platform web` — succeeds, bundles cleanly.
- **Lint:** not configured in this project (no `.eslintrc`/`eslint.config.*`, no lint script in `package.json`) — nothing to run.
- **Tests:** not configured in this project (no test framework, no `*.test.ts(x)` files outside `node_modules`, no test script in `package.json`) — nothing to run.
- **Android smoke tests:** not performed — see section 6.
- **iOS tests (simulator or device):** not performed, not claimed — see section 7.

---

## 9. Known limitations (carried forward, not introduced by RC-1)

See `docs/ROADMAP.md`'s "Known technical debt" for the full list. Notable ones relevant to release readiness: no automated test suite exists for this project at all; the customer-tracking Edge Function has zero type-check coverage; CSV/PDF export has not been exercised on a real native device; signature capture has not been device-tested on physical hardware.

## 10. Deployment prerequisites

- The `customer-tracking` Edge Function has never been deployed via the Supabase CLI in any session to date (per `docs/ARCHITECTURE.md`'s deployment guide) — this must happen before the public tracking feature works in any real environment, independent of RC-1.
- Environment secrets (`SUPABASE_SERVICE_ROLE_KEY`, `TRACKING_IP_HMAC_SECRET`, `ALLOWED_TRACKING_ORIGINS`) must be set per that same guide.
- No CI/CD pipeline exists in this repository — builds/deploys are manual today.

## 11. Production checklist

- [x] Phase 8 regression arc closed and committed
- [x] Admin All Deliveries / Audit Log scrolling fixed and code-validated
- [x] ConfirmModal safe-area padding fixed (shared, cascades app-wide)
- [ ] Android on-device smoke test of RC-1 changes (this document's section 6)
- [ ] iOS simulator/device validation of RC-1 changes and the "potential risks" in section 5
- [ ] Fix the 6 same-class scrolling bugs identified in section 2 (recommended before any real user sees them)
- [ ] Fix the 4 remaining modal safe-area gaps identified in section 2b
- [ ] `customer-tracking` Edge Function deployed and live-verified
- [ ] Automated test suite (currently none) — at minimum around status-transition/proof-validation logic per `docs/ROADMAP.md`
- [ ] CI/CD pipeline

## 12. Remaining production risks

1. **Highest:** the 6-screen scrolling/overlap bug (section 2) — same severity as the originally-reported issue, unfixed, one instance gates actual delivery completion (courier proof-of-delivery screen) and one is the app's only unauthenticated public route.
2. Facility workflow has no realtime/refresh parity with admin/courier equivalents — facility users can act on stale data (section 3).
3. Several silent-failure UX gaps (SLA fetch errors, courier availability-change errors, delivery-event write failures) that fail invisibly rather than informing the user (section 3).
4. Zero iOS validation of any kind to date, for either the Phase 8 arc or RC-1.
5. No deployed Edge Function — the tracking feature doesn't work in a real environment yet regardless of app-side correctness.
6. No automated regression test suite — every fix in this project to date has been manually/live-validated, which doesn't scale and has already once let a real regression (the Phase 8 permission bug) ship undetected.

## 13. Release readiness assessment

- **Feature completeness:** ~90% — all planned Phase 1–8 functionality is implemented; primarily missing is the never-built admin courier-provisioning workflow (documented, deliberately deferred) and notification infrastructure (deliberately out of scope per `ROADMAP.md`).
- **Production readiness (overall):** ~55% — core business logic is solid and now regression-tested, but a confirmed same-severity UX bug remains open on 6 screens, several silent-failure paths exist, no CI/tests, and the Edge Function has never been deployed.
- **Android readiness:** ~65% — Phase 8 arc is live-validated on Android; RC-1's own changes are not yet Android-tested by anyone; the 6-screen bug and modal gaps are unaddressed.
- **iOS readiness:** ~15% — zero testing of any kind has occurred on iOS, for any phase of this project, at any point. Static analysis found no confirmed blocker, but "no confirmed blocker in static analysis" is not the same claim as "works."

## 14. Recommendation

- **Ready for internal beta:** Conditionally — Android only, and only after you complete the on-device Android smoke test in section 6, and ideally after the 6-screen scrolling bug is fixed (it's the same defect class your internal testers would report again).
- **Ready for external TestFlight testing:** No. Zero iOS validation exists. Do not distribute to iOS testers on the basis of this report.
- **Ready for production:** No. Outstanding: the 6-screen scrolling bug, no deployed Edge Function, no CI/automated tests, zero iOS coverage, and several unvalidated Android smoke-test items.

## 15. Recommended next milestone

**RC-1.1 — same-pattern scrolling fix rollout.** Apply the now-proven `FlatList` + `useSafeAreaInsets()` pattern to the 6 confirmed-affected screens (section 2) and the 4 remaining modal safe-area gaps (section 2b), in the same low-risk, mechanical style as this pass. This is the highest-leverage next step: same fix, same confidence level, already fully diagnosed — no further investigation needed, just execution and Android/iOS validation.
