# Release Candidate Review

**As of:** `phase-8-debug`, commit `6736a35`, 6 commits ahead of `origin/main`, not merged. This review synthesizes every milestone and audit performed to date in this project's documented history — it introduces no new findings beyond what's already recorded in the documents it cites, except where noted.

---

## 1. Completed milestones

1. **Phases 1–8** (`docs/PHASE_HISTORY.md`) — foundation, auth, live data across all three roles, real-time dispatch, proof of delivery (+ hardening), customer tracking (+ abuse protection), and operations/administration (exceptions, cancellation, reassignment, courier availability, KPI dashboard, search/filter/sort/export, audit log, SLA monitoring).
2. **Phase 8.1 — regression fix arc** (`docs/PHASE_8_REGRESSION_REPORT.md`) — CLOSED, live-validated. Fixed a critical permission regression that had broken courier assignment/reassignment and availability entirely (migration `0009`), an orphaned-courier-profile data-consistency gap (`0010`), and an inactive-courier availability-gate gap (`0011`).
3. **RC-1 — Production Hardening** (`docs/RELEASE_READINESS.md`) — CLOSED, Android-validated by the developer. Fixed a confirmed scrolling/viewport-boundary defect class across 8 screens and 5 modal/sheet components, plus one targeted `KeyboardAvoidingView` fix.

## 2. Completed features

Every role has a live, working Supabase-backed portal:
- **Facility:** delivery request submission, delivery list (search), delivery detail with chain-of-custody timeline, customer tracking-link management.
- **Courier:** assigned-jobs list, full status-transition lifecycle, proof-of-delivery capture (photo + signature + confirmation), exception reporting, self-service availability.
- **Admin:** dispatch dashboard with KPIs and charts, delivery list (search/filter/sort/export), delivery detail with assignment/reassignment/cancellation/exception-resolution, courier roster, audit log.
- **Anonymous:** token-based, unauthenticated customer tracking with rate-limiting/abuse protection.

## 3. Known limitations

Consolidated from `docs/ROADMAP.md`'s "Known technical debt" and this session's own audits — not re-derived, just gathered in one place for this review:

- No admin courier-provisioning workflow exists in the app (courier accounts are created entirely outside the app, via direct SQL/Dashboard) — the root cause behind the Phase 8.1 orphaned-profile fix, and still true today; the fix closed the *consistency* gap, not the *missing workflow* itself.
- No push/SMS/email notification infrastructure of any kind — deliberately deferred, documented as such throughout.
- No GPS/live location tracking, no route optimization, no courier earnings — all explicitly future/undefined scope.
- No proof-rejection/dispute workflow.
- Facial recognition / automated image analysis on proof photos — explicitly, permanently out of scope (privacy stance, not a deferral).
- `sla_rules` has no admin-facing editor (thresholds are seeded defaults, SQL-Editor-only to change).
- `audit_log` is not retroactive — coverage starts from Phase 8 forward only.

## 4. Technical debt

- **No automated test suite** (`docs/TEST_STRATEGY.md`) — the most consequential item on this list, given the Phase 8.1 regression's own incident history (a permission bug that shipped and was only caught by live testing, not automated verification).
- **No CI/CD** (`docs/CI_CD_PLAN.md`) — every validation to date has been run manually, by hand, in each work session.
- **The "active delivery" terminal-status rule is duplicated in three places** (SQL + two TypeScript locations, `docs/BUSINESS_RULES.md`) with no compiler-enforced sync.
- **`admin_get_operations_kpis()`'s trend query has no guard rail on an extreme custom date range** — a performance edge case, not a correctness bug.
- **CSV/PDF export and signature capture have never been exercised on physical native hardware** — code-traced/web-export-validated only, per `docs/ROADMAP.md`.
- **The customer-tracking Edge Function has zero automated type-check coverage** (Deno globals don't fit this project's Node-oriented `tsc` config) and, as of this review, **has never been deployed** (`docs/EDGE_FUNCTION_DEPLOYMENT_CHECKLIST.md`).
- **No `eas.json`, no `ios.bundleIdentifier`** — a first iOS build cannot be created today (`docs/IOS_RELEASE_CHECKLIST.md`).
- **Six confirmed-but-lower-priority items deferred out of RC-1.1's fix scope**, still open: the two "potential risk, not implemented" keyboard cases (admin courier-picker/cancel-reason modals, `ExceptionReportModal`'s notes field), the `SignatureCaptureModal` edge-gesture-vs-iOS-back-swipe risk, and several silent-failure UX gaps from the production UX audit (SLA-fetch errors, courier-availability-change errors, and facility workflow's lack of realtime/refresh parity with the admin/courier equivalents).

## 5. Security review

Grounded in `docs/SECURITY_GUIDE.md`'s own structure, not re-derived from scratch:

- **Core model (RLS + server-authoritative RPCs) is sound and consistently applied** — every write of consequence goes through a validated RPC, never a direct client-side table write for anything requiring business-rule enforcement. This was directly stress-tested by the Phase 8.1 regression fix itself, which required understanding this exact model precisely to diagnose and repair correctly.
- **Proof-of-delivery, tracking-link, and abuse-protection controls** (Phases 6/7/7.1) are unchanged by this milestone and were independently, thoroughly reviewed at the time each shipped — no new finding here.
- **The one credential with `service_role` privilege** (the `customer-tracking` Edge Function) is correctly scoped and never exposed client-side, confirmed by direct re-read in `docs/EDGE_FUNCTION_DEPLOYMENT_CHECKLIST.md` — but the function itself is undeployed, so this control exists in code, not yet in production.
- **What is intentionally not implemented** (per `docs/SECURITY_GUIDE.md`) remains a deliberate, documented set of choices, not gaps discovered by this review.
- **New from this milestone's audits:** the Edge Function's monitoring is minimal (ad hoc log inspection only, no alerting) and its rate-limit thresholds remain untuned defaults — both flagged as acceptable for Beta but worth revisiting before wider release (`docs/EDGE_FUNCTION_DEPLOYMENT_CHECKLIST.md` §7).
- **No security review has been performed of the iOS build/signing pipeline itself**, because no iOS build has ever been created — this is a gap in coverage, not a known issue, and should be revisited once a first build exists.

## 6. Performance review

From the RC-1.1-era performance audit, restated for this review's completeness:
- `app/facility/deliveries.tsx` was the one screen combining an unbounded query with an unvirtualized list — **already fixed** in RC-1.1 (converted to `FlatList`).
- `DeliverySummaryRow` is not `React.memo`-wrapped — a real but explicitly **future-scale**, not current, concern; not fixed, since no confirmed bottleneck exists at today's data volumes.
- The "duplicate fetch on realtime-subscribe" pattern flagged by two independent audits was investigated and found to be **intentional** reconciliation-on-connect behavior (documented in `docs/ARCHITECTURE.md` since Phase 5), not a defect — explicitly not changed.
- No other confirmed performance bottleneck exists in the current codebase, per the same audit's file-by-file review of every list/dashboard screen.

## 7. Deployment risks

1. **The `customer-tracking` Edge Function is undeployed** — the public tracking feature does not work in any live environment today, independent of the app being otherwise correct. Highest-priority deployment risk on this list.
2. **No `eas.json`/`ios.bundleIdentifier`** — no iOS build of any kind can be produced until these are added; blocks both TestFlight and any future App Store submission equally.
3. **No CI/CD** — every release to date has depended on a human correctly running the right manual commands; there is no automated backstop against a change that breaks the build being merged.
4. **Apple Developer Program enrollment status is unconfirmed** — this review cannot verify it from the repository; must be confirmed with you directly before iOS work can proceed past configuration.

## 8. Operational risks

1. **No monitoring/alerting on the one public, unauthenticated surface** (the tracking Edge Function) beyond manual log inspection — acceptable at Beta scale, not at production scale.
2. **No automated regression protection** — every future change carries the same undetected-regression risk that produced the Phase 8.1 incident, until `docs/TEST_STRATEGY.md` is acted on.
3. **`sla_rules` and courier activation both require direct SQL/Dashboard access to change** — an operational bottleneck (every change needs someone with database access, not just app access) rather than a correctness risk, but worth the team's awareness before it becomes a support burden.
4. **Rate-limit thresholds on the tracking endpoint are untuned defaults** — low risk at Beta traffic volumes, worth revisiting with real usage data before wider release.

## 9. Recommendations

1. Deploy the `customer-tracking` Edge Function early in this milestone — it's fully reviewed, low-risk, and currently the single most "ready but not done" item blocking a complete feature set in any live environment.
2. Resolve `docs/IOS_RELEASE_CHECKLIST.md`'s configuration blockers (bundle identifier, `eas.json`) next — they're prerequisites for everything else iOS-related and require no code changes.
3. Implement `docs/CI_CD_PLAN.md`'s four-job pipeline before external beta begins — cheap, and closes the "no automated backstop" operational risk for the duration of the beta period at minimum.
4. Begin `docs/TEST_STRATEGY.md`'s unit-test tier (pure functions, no framework-setup risk) opportunistically alongside other Beta Readiness work — it's the least schedule-disruptive way to start closing the regression-detection gap that already has a real incident behind it.
5. Do not treat RC-1's Android validation as a substitute for iOS validation anywhere in external communication — the two are tracked separately for a reason (`docs/RELEASE_READINESS.md`), and this review reinforces that distinction rather than blurring it.

## 10. Go / No-Go assessment

| Target | Assessment | Basis |
|---|---|---|
| **Internal Android beta** | **GO** | RC-1 CLOSED, Android-validated by the developer, no open blocker specific to this scope. |
| **Internal iOS beta** | **NO-GO** | No iOS build can be created today — configuration blockers in `docs/IOS_RELEASE_CHECKLIST.md` must be resolved first. Not a code-quality gate, a literal capability gap. |
| **External beta (either platform)** | **NO-GO** | `customer-tracking` Edge Function is undeployed — external testers are, by definition, more likely to include the anonymous tracking-link recipients this feature is for; shipping a known-non-functional feature to external users is avoidable and shouldn't happen. |
| **Production / App Store & Play Store release** | **NO-GO** | Blocked on all of the above, plus no CI/CD, no automated tests, and the still-open device-validation items in `docs/RELEASE_READINESS.md` §11. This review makes no production-readiness claim, consistent with every document it cites. |

**Overall:** this is a legitimate release *candidate* for internal Android use today, and a well-scoped, mostly-configuration (not code-quality) set of blockers stands between here and internal iOS + external beta. Nothing found in this review suggests a deep or open-ended problem — every item above has either an owner-actionable next step already written down in this milestone's other documents, or an explicit "confirm with you" dependency that isn't a technical unknown, just an unverified fact this review couldn't check from the repository alone.
