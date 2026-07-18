# Release Readiness — RC-1 (Production Hardening)

**Status:** RC-1.1 in progress. All confirmed scrolling/viewport-boundary defects (the original 2 screens plus the 6 identified in the prior pass) and all confirmed modal/sheet safe-area gaps have now been code-fixed and statically validated. **No Android or iOS device/simulator testing has been performed on any of this work, in any session.** RC-1 is not complete and is not being marked complete — device validation is the sole remaining gate.

## What RC-1 is

Not a feature-development phase. A polish/reliability/UX/deployment-readiness pass following the Phase 8 regression-fix arc (see `docs/PHASE_8_REGRESSION_REPORT.md`, CLOSED as of commits `3b410c2`/`64f8e91`/`d4a64c5`). This document covers everything since that closure and has not altered any Phase 8 documentation.

---

## 1. RC-1 foundation (commit `5ac6596`, already committed)

`src/components/AppScreen.tsx`, `app/admin/deliveries.tsx`, `app/admin/audit-log.tsx`, `src/components/ConfirmModal.tsx` — see that commit and the prior version of this document for detail. Unchanged by this pass.

## 2. RC-1.1 — code-fixed this pass, not yet committed

### 2a. The six screen defects (Part 1) — all fixed

Root cause for all six, restated once since it's identical: each screen's `AppScreen scroll={false}` content is properly bounded (fixed at the shared-component level in the foundation commit), but the screen's own `ScrollView` had `contentContainerStyle` with no `style={{flex:1}}` of its own — so it never claimed the bounded space and never became a real, height-constrained scroll container. Fix pattern, per screen, chosen as the **smallest correct option** for that screen's actual content shape:

| Screen | Content shape | Pattern chosen | What changed |
|---|---|---|---|
| `app/track/[token].tsx` | Heterogeneous cards (status, route, timeline, confirmation) — not a repeated collection | `AppScreen(scroll=false)` + `flex:1` `ScrollView` | Added `style={styles.scroll}` (`flex:1`) to the `ScrollView`; `contentContainerStyle` bottom padding now `insets.bottom + spacing.md` via `useSafeAreaInsets()`, replacing the fixed `spacing['3xl']`. Last timeline event and the delivery-confirmation footer now scroll fully above system controls. Anonymous token-based access, loading/not-found/expired/error/status/timeline behavior all unchanged — verified no query/fetch/error-handling line was touched. |
| `app/admin/index.tsx` | Stat cards + charts + two bounded lists (top facilities, recent activity) — not a single repeated collection | Same `flex:1` `ScrollView` pattern | Same fix shape. Recent-activity/top-facilities lists (already server-capped, confirmed in the prior performance audit) left as plain `View`+`.map()` — no FlatList conversion, since there's no confirmed bottleneck and converting would be a bigger change than the actual defect warrants. |
| `app/courier/index.tsx` | Two titled, independently-empty-stated sections (Active/Completed), each a small bounded collection (one courier's own jobs) | Same `flex:1` `ScrollView` pattern, sections preserved as-is | Not converted to `SectionList` — that would be a larger structural change than the confirmed defect (a scrolling bug, not a performance problem) justifies, and risks altering the existing two-section/per-section-empty-state visual structure the instructions said to preserve. |
| `app/facility/deliveries.tsx` | Single homogeneous collection, **unbounded query** (no `.limit()`) | Converted to `FlatList` | The one screen among the six also flagged by the earlier performance audit as a real (if not urgent) risk — same conversion already proven on `admin/deliveries.tsx`/`admin/audit-log.tsx`. `style={{flex:1}}`, `contentContainerStyle` with `insets.bottom + spacing.md`. The existing three-way empty-state conditional (no deliveries / no search matches / error) sits outside the list-rendering branch and was left untouched — by the time the `FlatList` branch is reached, data is already guaranteed non-empty, so no `ListEmptyComponent` was needed. Search, `matchesSearch` logic, and navigation destination unchanged. |
| `app/courier/jobs/[deliveryId].tsx` | Heterogeneous cards + a full proof-of-delivery capture flow | `flex:1` `ScrollView`, **plus `KeyboardAvoidingView`** (see §3) | Signature capture and delivery-completion logic, proof requirements, and delivery lifecycle rules are untouched — confirmed by diff review (zero changed lines outside JSX wrapper/style code). |
| `app/admin/delivery/[id].tsx` | Heterogeneous detail cards + two `Modal` sheets | `flex:1` `ScrollView` for the main content; sheets fixed separately (§2b) | Assignment, reassignment, cancellation, and exception-resolution logic untouched — confirmed by diff review (zero changed lines outside JSX wrapper/style code touch any `assignCourierToDelivery`/`cancelDelivery`/`resolveException` call, argument, or RPC name). |

### 2b. Modal/sheet safe-area gaps (Part 2) — all fixed

| Component | Root cause | Fix |
|---|---|---|
| `src/components/ExceptionReportModal.tsx` | RN `Modal` portals outside `AppScreen`'s `SafeAreaView`. Additionally, its inner `ScrollView` (form fields + submit button) had no `style={{flex:1}}` inside the `maxHeight:'85%'`-capped sheet — a **functional** bug (content could overflow unscrollably), not just cosmetic. | Sheet gets `paddingBottom: insets.bottom + spacing.xl` (additive override on the existing uniform `padding: spacing.xl`, not a second padding source). `ScrollView` gets `style={{flex:1}}` so it properly claims remaining space within the capped sheet and its content becomes reachable. No validation, callback, or submission logic touched. |
| `src/components/SignatureCaptureModal.tsx` | Same missing safe-area padding on its sheet. No `ScrollView` exists in this component (content is short/fixed: title, instructions, error, fixed-height canvas, action buttons) — no structural scrolling bug here, cosmetic-padding-only gap. | Sheet gets the same `paddingBottom: insets.bottom + spacing.xl` override. Signature capture (`PanResponder`, `toDataURL`, quality metrics, `onSave` callback/payload) is completely untouched. |
| `src/components/ProofReviewSection.tsx` (`ProofViewerModal`) | Its full-screen image-viewer backdrop (not a bottom sheet — a centered, fade-presented viewer) had no safe-area awareness; the Download button sits below the centered image with only a flat `spacing.xl` bottom margin. | `viewerBackdrop` gets `paddingBottom: insets.bottom + spacing.xl`. Top clearance was deliberately **not** touched — out of the stated "bottom buttons/inputs/actions" scope, and the header there is non-interactive text/an icon, lower risk than the bottom action button; noted here rather than silently expanded. Proof-file fetching, signed-URL logic, and the download action itself are untouched. |
| `app/admin/delivery/[id].tsx` — courier-picker `Modal` | Same missing sheet safe-area padding, **plus** its inner courier-list `Scr0llView` had no `flex:1` inside the `maxHeight:'70%'`-capped sheet — same functional unscrollable-overflow risk as `ExceptionReportModal`. | Sheet gets the `insets.bottom`-based override. Renamed `courierList` → `courierListScroll`, now `flex:1`. The style's old `gap: spacing.sm` was never actually effective (it was applied to the `ScrollView`'s outer `style`, not a content container — real inter-row spacing was always coming from each row's own `marginBottom: spacing.sm`, which is untouched), so this is a no-visual-change correction, not a redesign. |
| `app/admin/delivery/[id].tsx` — cancel-delivery `Modal` | Same missing sheet safe-area padding. No `ScrollView` (content is short: header, notice, reason input, confirm button) — cosmetic-only gap, same category as `SignatureCaptureModal`. | Same `insets.bottom`-based override on the shared `modalSheet` style, applied per-instance. |

None of these changes touch `admin_assign_courier_to_delivery`, `admin_cancel_delivery`, `admin_resolve_exception`, `courier_report_exception`, `courier_create_exception_photo_upload`, `courier_finalize_proof_upload`, or any other RPC — confirmed by grep across the full diff (see §13, static regression audit).

## 3. Keyboard and small-screen review (Part 3)

Targeted, not blanket. Reviewed every touched screen and modal for TextInputs near a required action, per the explicit instruction **not** to add `KeyboardAvoidingView` everywhere by default.

**Implemented — one confirmed, strongly demonstrable case:** `app/courier/jobs/[deliveryId].tsx`. The recipient-name and multiline delivery-notes `TextInput`s sit directly above the "Verify & Mark Delivered" button — the single action that completes a delivery — with no OS-level compensation available on iOS (unlike Android's default `windowSoftInputMode="adjustResize"`, confirmed present in this project's Expo config in the prior audit). Wrapped the screen's `ScrollView` in `KeyboardAvoidingView` (`behavior={Platform.OS === 'ios' ? 'padding' : undefined}` — Android intentionally left alone since the OS already handles it, avoiding double-adjustment). This is additive only: with the keyboard closed, `KeyboardAvoidingView` has zero layout effect, so there is no visual change to this screen's normal state.

**Reviewed, not implemented — no confirmed obstruction:**
- `app/admin/deliveries.tsx`/`app/admin/audit-log.tsx` — search/filter `TextInput`s sit near the top of the screen, above the list, not near a bottom action. Low risk, unchanged from the RC-1 foundation pass.
- `app/admin/delivery/[id].tsx`'s courier-picker reason input and cancel-delivery reason input — both inside a `Modal` with `maxHeight` capping, not the full screen height; the submit action is a short scroll away, not hidden directly beneath the input in the way the courier completion flow is. Flagged as a **potential** risk requiring device validation, not implemented, since it isn't as strongly demonstrable as the courier completion case.
- `ExceptionReportModal.tsx`'s notes `TextInput` — same reasoning as the admin modals: inside a capped sheet, not the full screen, submit button is nearby but not immediately obscured in a way distinguishable from the general "any modal with a keyboard" case. Flagged as a **potential** risk, not implemented.

**Still requiring physical-device/simulator validation (cannot be resolved from static analysis, listed separately as instructed):**
- Whether the implemented `KeyboardAvoidingView` fix on the courier completion screen actually behaves correctly on a real iOS device (offset tuning, interaction with the screen's own header height, is a common source of subtle bugs that only show up on-device).
- The two "potential risk, not implemented" modal cases above.
- Signature-canvas edge-gesture-vs-iOS-back-swipe conflict (unchanged from the prior audit — `SignatureCaptureModal.tsx`'s canvas is inset only `spacing.xl` from the sheet edge).
- Font scaling and text truncation across all touched screens — no code-level red flag found, but this category inherently requires visual verification.
- Modal presentation-style conventions (iOS sheet vs. Android bottom-sheet) — no code-level issue found; not exercised visually.

---

## 4. Static regression audit (Part 4) — verified by direct diff review, not assumption

Every item below was checked by grepping the actual diff, not by re-reading the fix plan and assuming it held:

- ✅ No database or migration files changed — `git diff --stat -- supabase/` returns empty.
- ✅ No Phase 8 documentation changed — `git diff --stat -- docs/PHASE_8_REGRESSION_REPORT.md docs/PHASE_HISTORY.md` returns empty.
- ✅ No query conditions, mutation arguments, or RPC names changed — grepped the full diff for `supabase.`, `.rpc(`, `.from(`, and every specific RPC-wrapper name used across the touched screens (`assignCourierToDelivery`, `cancelDelivery`, `resolveException`, `reportException`, `createExceptionPhotoUpload`, `fetchDeliveryTracking`, `handleSave`/`computeSignatureMetrics`, `onSave`/`onPrimary` callback wiring) — zero matches in the added/removed lines.
- ✅ No authorization or role-routing logic changed — grepped for `auth_role`, `role ===`, `Stack.Protected` — zero matches; none of the touched files even contain routing/guard logic (that lives in `app/_layout.tsx`, `app/admin/_layout.tsx`, etc., none of which were touched).
- ✅ No delivery-state transition rules changed — same grep pass covered every status-transition call site; zero matches.
- ✅ No signature payload or storage behavior changed — `SignatureCaptureModal.tsx`'s `handleSave`/`computeSignatureMetrics`/`onSave` call is byte-identical; only the wrapping `View`'s style changed.
- ✅ No public tracking lookup behavior changed — `track/[token].tsx`'s `load()`/`fetchDeliveryTracking()`/polling/backoff logic is byte-identical; only the `ScrollView`'s style and contentContainerStyle changed.
- ✅ No new nested vertical `ScrollView`s in the touched screens — counted `<ScrollView`/`<FlatList` occurrences per file; `admin/delivery/[id].tsx` has two, but they live in separate, non-nested subtrees (the main screen content, and a modal portal's own content) — confirmed by structural re-read, not just the count.
- ✅ No arbitrary platform-specific padding introduced — grepped every added line for a hard-coded numeric `padding`/`paddingBottom`/`paddingTop` value; zero matches. Every padding value added this pass is `insets.bottom + spacing.md` or `insets.bottom + spacing.xl` (a device-derived value plus an existing design-token constant).

## 5. TypeScript/static validation status

- `npx tsc --noEmit` — clean, re-confirmed after every file's edits and again after the full batch.
- `npx expo-doctor` — 17/18. The one failure is the same pre-existing, unrelated `expo` `54.0.35`→`54.0.36` patch-version drift noted in every prior validation run this project — not introduced or affected by this pass (no `package.json` change).
- `npx expo export --platform web` — succeeds, bundles cleanly.
- Lint: still not configured in this project (no `.eslintrc`/`eslint.config.*`, no lint script).
- Tests: still not configured (no test framework, no `*.test.ts(x)` outside `node_modules`).

## 6. Android validation status

**Not performed, for any of this pass's changes.** No emulator or physical Android device is available to this agent in this environment. This is unchanged from the RC-1 foundation commit's status. The Phase 8 regression arc's own Android validation (already recorded in `docs/PHASE_8_REGRESSION_REPORT.md`) remains accurate and unaffected, but does not cover any UI/layout work from RC-1 or RC-1.1.

## 7. iOS validation status

**Not performed, not claimed as performed.** No iOS simulator or physical device is available to this agent in this session. §3 above is the complete iOS-relevant coverage to date: static code analysis and one narrowly-scoped, code-level `KeyboardAvoidingView` fix, neither of which constitutes device testing.

---

## 8. Updated release blockers

1. **Android on-device validation of all RC-1 + RC-1.1 changes** — the eight screens, `ConfirmModal`, and the three named modal components, none of which have been exercised on a real device or emulator by anyone in this project's history to date. This is now the single largest gap, since all identified code-level defects have been fixed.
2. **iOS validation, complete absence of** — zero testing of any kind on iOS, for any phase of this project.
3. Production UX findings from the earlier audit (silent SLA-fetch-error handling, courier-availability-change silent failures, facility workflow's lack of realtime/refresh parity, etc.) — still confirmed, still unfixed, still out of scope for RC-1.1 per your instruction to fix only the scrolling/safe-area defects this pass.
4. No deployed `customer-tracking` Edge Function — the public tracking feature doesn't work in a real environment yet, independent of any app-side fix.
5. No CI/CD pipeline, no automated test suite.
6. The two "potential risk, not implemented" keyboard cases and the signature-canvas gesture-conflict risk from §3, pending device validation.

## 9. Revised readiness percentages

- **Feature completeness:** ~90% (unchanged — this pass added no features, by design).
- **Production readiness (overall):** ~65% (up from ~55%) — every confirmed same-class scrolling/safe-area defect identified in the prior audit is now code-fixed; the remaining gap is almost entirely device validation and the pre-existing UX/deployment findings, not undiagnosed code defects.
- **Android readiness:** ~65% (unchanged from the foundation-commit assessment) — Phase 8 arc is live-validated on Android; none of RC-1/RC-1.1's UI work has been Android-tested by anyone yet. The code is more complete than before, but "readiness" here tracks validation, not just code state.
- **iOS readiness:** ~20% (up slightly from ~15%, reflecting the confirmed keyboard-obstruction fix and the fact that no static red flags remain outstanding) — still zero device-level testing of any kind.

## 10. Recommendation

- **Ready for internal beta:** Conditionally — Android only, pending the on-device smoke test that has never been run (§6). Stronger case than the foundation commit alone, since the specific bug your testers would most likely hit (scrolling/overlap) is now fixed on all 8 known-affected screens, not just 2.
- **Ready for external TestFlight testing:** No. Zero iOS device/simulator validation exists anywhere in this project's history, on any of this work.
- **Ready for production:** No. Blocked on Android + iOS device validation, the undeployed Edge Function, no CI/tests, and the still-open (deliberately out-of-scope-this-pass) UX findings from §8.

## 11. Recommended next milestone

**Device validation pass.** Every confirmed, statically-diagnosable defect in the RC-1 scope is now fixed. There is no more "find more bugs by reading code" work left to do productively here — the next step is inherently a device/emulator session: run the Android smoke test this document has deferred since the foundation commit, get an iOS simulator or device in front of this work for the first time in the project's history, and specifically verify the `KeyboardAvoidingView` fix and the two "potential risk" modal cases from §3. Code-level work should pause until that feedback exists, to avoid guessing at fixes for problems no one has actually observed.
