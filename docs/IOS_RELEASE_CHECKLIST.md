# iOS Release Checklist — Beta Readiness

**Type:** Static audit + EAS/TestFlight readiness assessment. No build was created, no submission was attempted, no code was changed. Every finding below is traced to an actual file in this repository as of `phase-8-debug` (commit `6736a35`), not assumed from a template checklist.

**Scope note:** this document does not reduce or replace `docs/RELEASE_READINESS.md`'s existing statement that **zero iOS device or simulator testing has occurred, by anyone, at any point in this project's history.** Everything below is either a static configuration finding or an explicit statement that device validation is required — nothing here should be read as "iOS tested" or "iOS ready."

---

## 1. Findings, by category

Legend: 🟢 READY · 🟡 ACTION REQUIRED · 🔵 DEVICE VALIDATION REQUIRED

### App configuration (`app.json`)

| Item | Status | Detail |
|---|---|---|
| `ios.bundleIdentifier` | 🟡 **ACTION REQUIRED** | **Does not exist.** `app.json`'s `ios` block contains only `{ "supportsTablet": true }`. Without a bundle identifier, no EAS iOS build — dev, preview, or production — can be created at all. This is the single highest-priority iOS blocker in this document. |
| `ios.buildNumber` | 🟡 ACTION REQUIRED | Not set. EAS can auto-increment this (`"autoIncrement": true` in `eas.json`, once that file exists), but it's unset today because `eas.json` doesn't exist either. |
| App name / slug / scheme | 🟢 READY | `"name": "Roots Medical Courier"`, `"slug": "rmc-app"`, `"scheme": "rmc"` all set and reasonable. |
| `orientation` | 🟢 READY | Locked to `"portrait"` — matches the app's actual layouts (nothing in this codebase was built for landscape). |
| `userInterfaceStyle` / `backgroundColor` | 🟢 READY | `"dark"` / `"#0B151C"` — matches the app's dark design system throughout. |
| `android.package` | 🟡 ACTION REQUIRED (not iOS, noted for completeness) | Also missing, mirroring the iOS gap. Out of this document's scope but will block Android production/EAS builds identically — flagging since it's the same class of gap and cheap to fix alongside. |

### Permissions / Info.plist / usage-description strings

| Item | Status | Detail |
|---|---|---|
| Camera usage description | 🟢 READY | `expo-image-picker` plugin config in `app.json` supplies `cameraPermission`: *"Roots Medical Courier uses the camera to capture delivery photos as proof of delivery."* Expo's config-plugin system generates the corresponding `NSCameraUsageDescription` Info.plist entry automatically at build/prebuild time — this does not need to be hand-written. |
| Photo library usage description | 🟢 READY | Same plugin, `photosPermission`: *"Roots Medical Courier uses your photo library to attach a delivery photo as proof of delivery."* Generates `NSPhotoLibraryUsageDescription` the same way. |
| Location permissions | 🟢 READY (N/A) | No `expo-location` dependency, no location code anywhere in `app/`/`src/`. GPS/location tracking is a documented, explicitly out-of-scope future phase (`docs/ROADMAP.md`, "Live GPS / background location tracking"). Nothing to configure because nothing uses it. |
| Notification permissions | 🟢 READY (N/A) | No `expo-notifications` dependency, no push infrastructure anywhere (`docs/ROADMAP.md` explicitly defers this — "Push notifications... Phase 5 explicitly built in-app banners only, by design"). Nothing to configure. |
| Microphone / contacts / bluetooth / other | 🟢 READY (N/A) | No dependency in `package.json` requires any of these. |
| Export-compliance declaration (`ITSAppUsesNonExemptEncryption`) | 🟡 ACTION REQUIRED | Not declared in `app.json`'s `ios.infoPlist`. The app only uses standard HTTPS/TLS (via Supabase, fetch, `expo-*` packages) — typically exempt — but App Store Connect will prompt for this at every submission unless it's declared once in config (`"ios": {"infoPlist": {"ITSAppUsesNonExemptEncryption": false}}`). Minor, but worth fixing before first submission to avoid a manual dialog on every build. |
| Any other `NSUsageDescription` key | 🟢 READY (N/A) | No dependency in this project requires one beyond camera/photos, both already covered above. |

### Icons, splash screen, launch screen

| Item | Status | Detail |
|---|---|---|
| App icon | 🟢 READY | `assets/icon.png` referenced at `app.json`'s top level (`"icon": "./assets/icon.png"`), applies to iOS by default when no `ios.icon` override exists. |
| Splash screen | 🟡 **ACTION REQUIRED** | `assets/splash-icon.png` exists in the repository but **is never referenced anywhere in `app.json`**, and `expo-splash-screen` is not a listed dependency or plugin. This asset appears to have been prepared but never wired up. Without explicit splash configuration, Expo SDK 54's default prebuild behavior will generate a bare/default splash (typically just the background color, no icon) rather than whatever this asset was intended to show. Needs either an `expo-splash-screen` plugin entry referencing `splash-icon.png`, or a deliberate decision that the default is acceptable. |
| Android adaptive icon | 🟢 READY (not iOS, noted for completeness) | Fully configured (`android.adaptiveIcon`, three separate foreground/background/monochrome images) — asymmetric with the iOS splash gap above. |

### Fonts

| Item | Status | Detail |
|---|---|---|
| Custom fonts | 🟢 READY (N/A) | `expo-font` is a dependency and registered as a plugin, but grepping `app/` and `src/` finds no `useFonts`/`Font.loadAsync` call anywhere — no custom font is actually loaded. `expo-font` is present because `@expo/vector-icons` depends on it internally for icon glyph fonts, not for a custom typeface. Nothing to configure; system fonts are used throughout. |

### StatusBar, SafeArea, KeyboardAvoidingView, gestures

These four were the direct subject of the RC-1/RC-1.1 milestone (`docs/RELEASE_READINESS.md`) — summarized here for iOS-specific completeness, not re-audited:

| Item | Status | Detail |
|---|---|---|
| `StatusBar` configuration | 🟢 READY | Set once, globally, in `src/components/AppScreen.tsx` (`style="light"`) — no per-screen override exists or is currently needed (app is dark-themed throughout). |
| SafeArea handling | 🔵 DEVICE VALIDATION REQUIRED | Comprehensively fixed across every screen and modal in RC-1/RC-1.1 (`useSafeAreaInsets()`, dynamic bottom padding, no hard-coded values). Statically correct per two independent audit passes; **never confirmed on real iOS hardware** — notch/Dynamic Island/home-indicator geometry is iOS-model-specific and can only be truly confirmed on-device or in a simulator. |
| `KeyboardAvoidingView` usage | 🔵 DEVICE VALIDATION REQUIRED | One targeted implementation (`app/courier/jobs/[deliveryId].tsx`, `behavior="padding"` on iOS only). Offset tuning against a real keyboard and this screen's actual header height is a documented, known source of subtle bugs invisible to static review — see `docs/RELEASE_READINESS.md` §3/§11. |
| Gesture handling | 🔵 DEVICE VALIDATION REQUIRED | `SignatureCaptureModal.tsx`'s drawing canvas (`PanResponder`) is inset only `spacing.xl` (24px) from its sheet's edge — within iOS's system edge-swipe-back gesture recognition zone (~20–30pt) on a push-navigated screen. Whether RN's `Modal` presentation suppresses the underlying screen's edge-pan recognizer cannot be determined from code; this is the single highest-priority gesture item for device testing. |

### Deep links

| Item | Status | Detail |
|---|---|---|
| Custom URL scheme | 🟢 READY | `scheme: "rmc"` is set — sufficient for `expo-router`'s own internal deep-linking needs (auth redirects, etc.). |
| Universal links (`associatedDomains`) | 🟢 READY (N/A, by design) | Not configured, and not currently needed: the public tracking route (`app/track/[token].tsx`) is designed to be opened in any browser by an anonymous recipient — it does not need to deep-link into the native app. If a future requirement emerges to open tracking links directly in-app from Messages/Mail/etc., this would need `ios.associatedDomains` plus an Apple App Site Association file hosted on the production domain — not needed for Beta Readiness. |

### Expo SDK / native dependency compatibility

| Item | Status | Detail |
|---|---|---|
| Expo SDK version | 🟢 READY (with one caveat) | SDK 54 (`"expo": "~54.0.35"`). `expo-doctor` has consistently reported one patch-version drift (`54.0.35` installed vs `54.0.36` expected) throughout this entire project's history — cosmetic, not a compatibility blocker, but should be cleared (`npx expo install --check`) before a release build to avoid confusion. |
| Native dependency list | 🟢 READY | Every dependency in `package.json` (`react-native-svg`, `react-native-safe-area-context`, `react-native-screens`, `@react-native-async-storage/async-storage`, `expo-image-picker`, `expo-image-manipulator`, `expo-print`, `expo-sharing`, `expo-clipboard`, `expo-crypto`, `expo-file-system`, `expo-font`, `expo-linking`, `expo-status-bar`, `@expo/vector-icons`) is a standard, actively-maintained Expo-managed package with iOS support — none require ejecting from the managed workflow or custom native code. |
| Package/SDK compatibility check | 🟡 ACTION REQUIRED (verify at build time) | Not independently re-verifiable from static analysis alone without live registry/EAS access from this environment. Run `npx expo-doctor` and `npx expo install --check` immediately before the first EAS build to catch any version drift beyond the one already-known Expo patch mismatch. |

### File permissions

| Item | Status | Detail |
|---|---|---|
| Camera roll / file system access | 🟢 READY | Handled entirely through `expo-image-picker` (photo capture/selection, permission strings already covered above) and `expo-file-system`/`expo-sharing` (CSV export, proof-photo temp storage) — both standard, sandboxed, App-Store-compliant APIs. No raw filesystem access outside the app's own sandbox anywhere in the codebase. |

---

## 2. EAS / TestFlight readiness

### Can an iOS preview build be created today?

`app.json` now has an `ios.bundleIdentifier` and `eas.json` now exists (both added this milestone) — the two blockers originally identified here are resolved at the configuration level. What remains depends on which of two genuinely different build paths is meant, and they should not be conflated:

**Simulator build (`eas build --platform ios --profile ios-simulator`)** — optional, cloud-compile-only validation:
- Can be created from Windows today, and **does not require a paid Apple Developer Program account** — a simulator target needs no code signing at all.
- **Cannot be run from Windows** — the resulting `.app` only launches inside the iOS Simulator, which is part of Xcode and only runs on macOS. Without a Mac, this build can be *produced* but not *opened*.
- **Does not constitute iOS runtime validation of any kind**, even if it were run. A successful compile only proves the native project builds — it says nothing about layout, keyboard behavior, gestures, permissions, or any of the `docs/RELEASE_READINESS.md` §11 device-validation items. Treat it as a build-health check, not a substitute for the device testing this project has never had.
- EAS builds consume build credits/minutes even for a simulator target — **this step may reasonably be deferred if build credits are limited**, since it validates less than it costs relative to a real device or Mac+Simulator session, which would need to happen eventually regardless.

**Preview build (`eas build --platform ios --profile preview`)** — installable on a physical iPhone:
- Requires an active Apple Developer Program membership (enrollment status unconfirmed — see below) and at least one physical device UDID registered with Apple, since it's signed for ad-hoc/internal distribution.
- This is the path that actually produces something installable on a real iPhone, once one is available — the simulator build above does not lead here on its own; they're separate profiles for separate purposes, not a "basic" and "advanced" version of the same thing.

### Can a production build be created?

Not yet, for the same two reasons above, plus:

3. **An Apple Developer Program account** must exist and be enrolled ($99/year, individual or organization). Not verifiable from this repository — must be confirmed with you directly.
4. **App Store Connect app record** must be created (bundle ID registered, app entry created) — depends on (3) and the bundle identifier from item 1.
5. **Signing credentials** (distribution certificate + provisioning profile) — `eas build` can generate and manage these automatically (`eas credentials`), which is the recommended path and requires no manual macOS keychain work, but still requires an authenticated Apple Developer account session during the EAS CLI flow.

### Which Apple Developer assets are still required?

- Apple Developer Program membership (active, paid) — **status unknown, must be confirmed with you.**
- App Store Connect app record (bundle ID, app name, primary category, age rating, etc.) — not yet created (depends on bundle identifier existing first).
- App Store screenshots (iPhone + iPad, per `supportsTablet: true`) — not yet produced; out of scope for a TestFlight-only internal build but required before any external/App-Store-facing submission.
- Privacy Nutrition Label answers (App Store Connect's data-collection questionnaire) — not yet prepared; should be informed by `docs/SECURITY_GUIDE.md`'s existing data-handling documentation, not started from scratch.
- App Store Connect API key or Apple ID + app-specific password, for EAS CLI/`eas submit` authentication — not yet generated.

### Which steps require macOS?

**None of the build steps** — `eas build --platform ios` compiles entirely on EAS's own macOS cloud infrastructure. macOS is only needed for:
- Running the iOS Simulator locally (Xcode Simulator app is macOS-only) — a real device or EAS's cloud build alone doesn't require this, but local iterative testing without a physical iPhone does.
- Any future bare/ejected native-module work requiring Xcode directly (not applicable here — see the native dependency table above; nothing in this project needs it today).

### Which steps can be completed from Windows?

Everything else: authoring `eas.json` and the `app.json` fixes above, `eas build:configure`, `eas build --platform ios --profile preview|production` (cloud-compiled), `eas credentials` (cloud-managed signing), `eas submit --platform ios` (uploads a completed build to App Store Connect/TestFlight), and all of the documentation/checklist work in this milestone.

---

## 3. Summary — what actually blocks a first iOS build

**Completed this milestone** (configuration-only, no application code changed):

- ✅ `ios.bundleIdentifier` set in `app.json` (`com.rootsmedicalcourier.app`).
- ✅ `eas.json` created, with `development`/`ios-simulator`/`preview`/`production` build profiles.
- ✅ `expo-splash-screen` installed and wired into `app.json`'s `plugins` array, referencing the previously-orphaned `assets/splash-icon.png`.
- ✅ `usesNonExemptEncryption: false` declared (`ios.config`), based on an actual audit of this codebase's cryptography use — see the prior turn's reasoning, not a blind default.

**Still open, in priority order:**

1. **EAS project linkage** — no `expo.extra.eas.projectId` exists yet; `eas build:configure` or `eas init` needs to run once, interactively, to establish this. Cannot be done from this session (no invented project ID).
2. **Apple Developer Program enrollment**, confirmed active — required for any signed device build (`preview`/`production`) or TestFlight distribution. Status unconfirmed from this repository; must be confirmed with you directly.
3. **Access to a physical iPhone or a compatible Mac** — required for any actual iOS runtime validation (safe area, `KeyboardAvoidingView`, gestures — see §1). A cloud-compiled simulator build alone does not substitute for this, per the corrected framing in §2.
4. **First successful iOS cloud build** — once (1) is resolved, run `eas build --platform ios --profile ios-simulator` (no Apple account needed, cloud-compile-only) and/or `--profile preview` (once (2) is resolved) to confirm the native project actually compiles with the new configuration.
5. **App Store Connect / TestFlight setup** — bundle ID app record, screenshots, Privacy Nutrition Label, App Store Connect API key/credentials — all deferred until distribution actually begins, not needed for an internal cloud-compile check.

Also worth doing opportunistically, not a hard blocker: run `npx expo-doctor`/`npx expo install --check` immediately before the first real build to clear the known Expo patch-version drift and catch anything new.

No build or submission was attempted while producing this document.
