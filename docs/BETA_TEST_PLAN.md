# Beta Test Plan

**Status of the app entering this plan:** MVP feature-complete, RC-1 CLOSED (Android validated by the developer; iOS not yet validated on any device — see `docs/RELEASE_READINESS.md`). This plan assumes the Beta Readiness milestone's remaining work (`docs/IOS_RELEASE_CHECKLIST.md`, `docs/EDGE_FUNCTION_DEPLOYMENT_CHECKLIST.md`) completes before external beta begins — internal beta on Android can start sooner, per the phasing below.

## Phasing overview

| Phase | Platforms | Testers | Gate to enter |
|---|---|---|---|
| **Internal beta** | Android (now); iOS once a device/simulator build exists | Team members, already familiar with the product | RC-1 CLOSED (already true) |
| **External beta** | Android + iOS | A small group of real facility/courier/admin users outside the immediate team | Internal beta exit criteria met (below) + `customer-tracking` Edge Function deployed (public tracking is customer-facing, so external testers must see a fully working feature, not a known-broken one) |

## Internal beta

### Android testers
Team members with physical Android devices or emulators. No blocker exists today — RC-1's scrolling/safe-area fixes are already developer-validated on Android.

### iPhone testers
Blocked until `docs/IOS_RELEASE_CHECKLIST.md`'s highest-priority items are resolved (bundle identifier, `eas.json`, a distributable build). Cannot begin sooner — there is currently no way to install this app on an iPhone at all, TestFlight or otherwise.

### Device matrix (internal beta)

| Platform | Minimum coverage recommended |
|---|---|
| Android | At least one recent (current-generation) device and one 2-3-year-old mid-range device — screen-size/notch/gesture-bar variance matters most for the safe-area work this milestone just shipped. Physical device preferred over emulator for at least one pass, since RC-1's whole premise was a bug invisible until run on real hardware. |
| iOS | At least one modern iPhone with a Dynamic Island or notch (safe-area geometry is the primary open risk per `docs/RELEASE_READINESS.md` §11) and, if available, one older Home-Button iPhone (different safe-area geometry entirely — no bottom inset to speak of, which exercises the "does the insets.bottom-based padding degrade gracefully to near-zero" case that hasn't been considered anywhere in this project's fixes to date). |

### User roles to cover
All four: **admin**, **facility user**, **courier**, and **anonymous tracking-link recipient** (no login) — every role has its own dedicated workflow and its own dedicated screens; none should be skipped.

### Test scenarios — internal beta

Derived directly from this project's own documented workflows (`docs/BUSINESS_RULES.md`, `docs/ADMIN_FACILITY_GUIDE.md`, `docs/COURIER_GUIDE.md`), not generic app-testing boilerplate:

1. **Auth & session:** sign in as each role; sign out; attempt sign-out as a courier with an active delivery (expect the sign-out gate to block it, per `courier_sign_out_precheck`); session persistence after app restart.
2. **Facility:** submit a new delivery request; view delivery list (search); view a delivery's chain-of-custody timeline; create/revoke/regenerate a customer tracking link.
3. **Admin — dispatch:** assign a courier to a requested delivery; reassign an in-progress delivery with a reason; cancel a delivery with a reason; view the dashboard KPIs/charts.
4. **Admin — operations:** resolve a reported exception, verifying it resumes at the correct prior status; view and filter the audit log; export a CSV and a PDF from the deliveries list.
5. **Courier — full lifecycle:** accept a job (assigned → en route to pickup → picked up → en route to dropoff); capture 1–10 proof photos; capture a signature; verify + mark delivered; confirm the delivery no longer appears as active.
6. **Courier — exception path:** report an exception mid-delivery with each exception type (specifically test "Other" with <10 characters, expect a client-side block matching the server's `NOTES_TOO_SHORT`); confirm the delivery shows as blocked from further courier action until an admin resolves it.
7. **Courier — availability:** toggle Available/Break while free; confirm Available is blocked while an active delivery exists (`ALREADY_BUSY`); confirm an inactive account (if testable — requires an admin to have deliberately left a test account inactive) shows the "Account inactive" notice and cannot select Available, per the RC-1.1 fix.
8. **Anonymous tracking:** open a tracking link in a browser with no account; confirm status/timeline/proof-availability display correctly; let a delivery reach `delivered` while the tracking page is open and confirm the poll picks it up without a manual refresh; test an expired/revoked link (expect the uniform rejection copy, never a raw error).
9. **The exact defect class this milestone fixed:** on every screen, deliberately scroll to the very last item/card and confirm it's fully visible and tappable above the system nav/home-indicator area — this is the literal regression this whole RC-1/RC-1.1 arc exists to have fixed; it should be explicitly re-verified by testers, not assumed fixed from the documentation alone.
10. **Keyboard interaction (courier completion screen specifically):** on `courier/jobs/[deliveryId]`, focus the recipient-notes field and confirm the "Verify & Mark Delivered" button remains reachable with the keyboard open — the one `KeyboardAvoidingView` case this milestone added, never device-tested until now.

## External beta

### Participants
A small number (recommend 3-5 per role) of real facility, courier, and admin users, plus anyone who would naturally receive a tracking link (a facility's actual delivery recipients) — not just internal staff pretending to be end users.

### Scope difference from internal beta
Same scenarios as above, but observed rather than scripted — external testers should use the app for real (or realistic-but-non-production) deliveries over a sustained period (recommend 1-2 weeks minimum), surfacing issues internal testers wouldn't think to try.

### Additional device matrix consideration
External testers bring uncontrolled device diversity by nature — this is a feature of external beta, not something to constrain. No additional matrix requirement beyond "collect what device/OS version each report came from" (see bug-report template below).

## Bug-report template

```
**Role:** admin / facility / courier / anonymous tracking
**Platform:** iOS / Android — device model, OS version
**App version/build:** (from app.json / EAS build number)
**Screen:** exact screen name or route
**Steps to reproduce:**
1.
2.
3.
**Expected behavior:**
**Actual behavior:**
**Screenshot/screen recording:** (attach if possible — especially valuable for layout/scrolling/keyboard issues, given this milestone's subject matter)
**Severity:** blocks a core workflow / degrades a workflow / cosmetic
**Reproducible?** always / sometimes / once
```

## Release criteria (to exit external beta and consider a production release)

- Zero open "blocks a core workflow" severity reports across all four roles.
- Every scenario in the internal beta list (§ above) re-verified as passing on at least one real iOS device and one real Android device.
- `docs/EDGE_FUNCTION_DEPLOYMENT_CHECKLIST.md` fully resolved (function deployed and live-verified).
- No open item from `docs/RELEASE_CANDIDATE_REVIEW.md`'s security review at "must fix before production" severity.

## Exit criteria (to end the beta phase itself, regardless of outcome)

- A fixed testing window has elapsed (recommend 2 weeks internal, 2 weeks external, adjustable) **or** release criteria are met early, whichever comes first — beta should have a defined end, not run indefinitely by default.
- Every reported bug has been triaged (not necessarily fixed) — "fixed," "won't fix this cycle," or "tracked for a future milestone," so nothing is silently dropped.

## What this plan does not cover

Facility Portal or Enterprise features — explicitly out of scope for this milestone, per your instruction, and therefore not scoped into this beta test plan either.
