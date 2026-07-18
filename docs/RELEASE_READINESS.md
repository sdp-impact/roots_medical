# Release Readiness — RC-1 (Production Hardening)

**Status: RC-1 CLOSED — Android validated; iOS validation deferred to Beta Readiness.** All confirmed scrolling/viewport-boundary defects (the original 2 screens plus the 6 identified in the prior pass) and all confirmed modal/sheet safe-area gaps are code-fixed, statically validated, committed, and pushed (`phase-8-debug`, commits `5ac6596`/`6ea13ba`). The developer validated these fixes on Android during development. This Claude session did not and could not independently perform device testing — no emulator or physical device is available in its sandboxed environment — and makes no claim to have done so; all agent-side validation was static (`tsc`/`expo-doctor`/`expo export`) and code-level diff review. No iOS simulator or physical-device testing has occurred; that work is explicitly deferred to the next milestone (Beta Readiness), not treated as a blocker to closing RC-1. This is not a production-readiness or iOS-readiness claim — see §8–§10.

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

**Performed by the developer during development, on a real device/emulator outside this session.** The developer validated the RC-1 and RC-1.1 scrolling/safe-area fixes on Android and confirmed they work as intended. This distinguishes two separate things that must not be conflated: (1) the developer's own Android validation, which is real, direct, on-device confirmation, and (2) this Claude session's own capability, which has no emulator or physical Android device available in its sandboxed environment and did not independently perform or claim to perform device testing at any point — every claim made directly by this agent in §1–§5 above is a code-level or static-tooling claim (diff review, `tsc`, `expo-doctor`, `expo export`), never a device-testing claim. The Phase 8 regression arc's own, separately-recorded Android validation (`docs/PHASE_8_REGRESSION_REPORT.md`) remains accurate and is a distinct, earlier body of work, unaffected by this pass.

## 7. iOS validation status

**Not performed, not claimed as performed, by anyone — developer or agent.** No iOS simulator or physical device is available to this agent in this session, and none has been used by the developer for this work either. §3 above is the complete iOS-relevant coverage to date: static code analysis and one narrowly-scoped, code-level `KeyboardAvoidingView` fix, neither of which constitutes device testing. This is deferred in full to the next milestone (Beta Readiness, §11) — it is not a blocker to closing RC-1, and RC-1's closure must not be read as an iOS-readiness claim.

---

## 8. RC-1 closure status

**No remaining blockers to RC-1 itself.** The scope of RC-1 — fixing the confirmed scrolling/viewport-boundary defect class and modal/sheet safe-area gaps — is code-complete, statically validated, and Android-validated by the developer. RC-1 is closed on that basis.

The items below are **not RC-1 blockers** — they are real, tracked work, explicitly moved to the next milestone (§11, Beta Readiness) rather than left ambiguously attached to RC-1's closure:

1. iOS device and simulator validation (including the two "potential risk, not implemented" keyboard cases and the signature-canvas gesture-conflict risk from §3).
2. TestFlight preparation.
3. `customer-tracking` Edge Function deployment.
4. CI/CD pipeline.
5. Automated test suite.
6. Remaining non-critical UX improvements from the earlier production UX audit (silent SLA-fetch-error handling, courier-availability-change silent failures, facility workflow's lack of realtime/refresh parity, etc.) — still confirmed, still unfixed, deliberately out of scope for RC-1/RC-1.1.

## 9. Revised readiness percentages

- **Feature completeness:** ~90% (unchanged — this pass added no features, by design).
- **Production readiness (overall):** not claimed here — still blocked on iOS validation, the undeployed Edge Function, and no CI/tests (see §8). RC-1's closure is a milestone claim, not a production-readiness claim.
- **Android readiness (for the RC-1/RC-1.1 defect class specifically):** developer-validated on-device — the scrolling/safe-area fixes in this document's scope are confirmed working on Android. This is not a claim that the entire application is Android-production-ready — only that this specific, previously-broken defect class is now fixed and confirmed.
- **iOS readiness:** not claimed here — zero device-level testing of any kind has occurred, by anyone, for any phase of this project (see §7).

## 10. Recommendation

- **Ready for internal beta:** Yes, Android — the developer has already validated the scrolling/safe-area fixes on-device, and the specific bug internal testers would most likely have hit (scrolling/overlap) is now fixed on all 8 known-affected screens, not just the original 2.
- **Ready for external TestFlight testing:** No. Zero iOS device/simulator validation exists anywhere in this project's history, on any of this work — TestFlight preparation is explicitly scoped into the next milestone (§11), not this one.
- **Ready for production:** No. Blocked on iOS device validation, the undeployed Edge Function, no CI/tests, and the still-open (deliberately out-of-scope-this-pass) UX findings from §8. This document makes no production-readiness claim.

## 11. Next milestone — Beta Readiness

RC-1 is closed. The next milestone, **Beta Readiness**, scopes in everything deferred out of RC-1's closure in §8:

1. **iOS device and simulator validation** — the first iOS testing of any kind in this project's history. Specifically verify the `KeyboardAvoidingView` fix on `courier/jobs/[deliveryId].tsx`, the two "potential risk, not implemented" modal keyboard cases from §3, the signature-canvas edge-gesture-vs-iOS-back-swipe conflict, font scaling, text truncation, and modal presentation-style conventions.
2. **TestFlight preparation** — contingent on (1) passing.
3. **`customer-tracking` Edge Function deployment** — the public tracking feature doesn't work in a real environment until this happens, independent of any app-side fix.
4. **CI/CD pipeline.**
5. **Automated test suite.**
6. **Remaining non-critical UX improvements** from the earlier production UX audit (silent SLA-fetch-error handling, courier-availability-change silent failures, facility workflow's lack of realtime/refresh parity, etc.).

Code-level work on RC-1's own scope should not resume without a specific, newly-observed defect — every statically-diagnosable issue in that scope has already been found and fixed.
