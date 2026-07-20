# CI/CD Plan — Beta Readiness

**Type:** Recommendation only. **No `.github/workflows` file has been created.** Confirmed by direct check: `.github/workflows/` does not exist anywhere in this repository as of `phase-8-debug` (commit `6736a35`). This document describes what a lightweight pipeline should contain; it does not implement it.

## Current state

- No CI/CD of any kind exists in this repository — no GitHub Actions, no other CI provider, no pre-commit/pre-push hooks.
- Every validation performed across the entire Phase 8 regression arc and RC-1/RC-1.1 (`tsc --noEmit`, `expo-doctor`, `expo export --platform web`) has been run manually, by hand, in each individual work session.
- No lint configuration exists (no `.eslintrc`/`eslint.config.*`, no lint script in `package.json`).
- No test framework exists (see `docs/TEST_STRATEGY.md`).

## Why a lightweight pipeline, not a comprehensive one

This project has no automated tests to run yet (see `docs/TEST_STRATEGY.md` — that's a separate, larger recommendation). A CI pipeline today can only catch what's already checked manually: type errors, Expo/dependency configuration drift, and bundler-level build failures. That's still valuable — it converts "someone remembered to run `tsc`" into "every push is guaranteed to have been checked" — but it should not be over-built with test-running infrastructure for tests that don't exist yet. Recommend implementing this now, and revisiting it once `docs/TEST_STRATEGY.md`'s Phase 1 (unit tests) lands.

## Recommended pipeline

**Trigger:** on every push to `main` and every pull request targeting `main` (adjust to include `phase-8-debug`-style long-lived branches if the team wants earlier signal — but PR-based triggering is the more standard default).

**Jobs, in order (fail fast — stop at the first failure rather than running all steps regardless):**

1. **Install** — `npm ci` (not `npm install` — reproducible, uses the committed `package-lock.json` exactly, fails if the lockfile is out of sync with `package.json`, which `npm install` would silently "fix" instead of catching).
2. **Typecheck** — `npx tsc --noEmit`. This is the check that caught the majority of real issues across this project's whole history when run manually; automating it is the single highest-value item in this plan.
3. **Expo Doctor** — `npx expo-doctor`. Catches dependency/SDK version drift (the same kind of Expo patch-version mismatch that's been a known, harmless finding throughout this project) before it silently accumulates into something that actually breaks a build.
4. **Export/build validation** — `npx expo export --platform web`. The cheapest available proxy for "does this actually bundle" without needing a full native build; catches import errors, missing assets, and Metro-level bundling failures that `tsc` alone wouldn't catch (e.g. a runtime-only JS error in code `tsc` considers type-safe).

**Explicitly not included yet:**
- Lint — no config exists; recommend adding ESLint (with the Expo/React Native preset) as a near-term follow-up, then adding it as a CI step at that point, not before.
- Automated tests — see `docs/TEST_STRATEGY.md`; add a `test` job once a framework and a first test suite exist.
- Native builds (`eas build`) — expensive, slow, and consumes EAS build credits; better triggered manually or on a release-tag push, not on every PR. Not recommended as a default CI job for a repo at this stage.
- Deployment (Edge Function, EAS submit) — deliberately manual for now, consistent with this project's existing practice of manual, deliberate deployment steps rather than auto-deploy-on-merge; automating this is a decision with real consequences (a bad deploy reaching production automatically) that shouldn't be bundled into a "lightweight" CI plan without an explicit choice to do so.

## Illustrative workflow (for review only — not created in this repository)

```yaml
# .github/workflows/ci.yml  (NOT CREATED — for review/approval only)
name: CI

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm

      - name: Install dependencies
        run: npm ci

      - name: Typecheck
        run: npx tsc --noEmit

      - name: Expo Doctor
        run: npx expo-doctor

      - name: Export (web) — build validation
        run: npx expo export --platform web
```

Notes on this illustrative file:
- `ubuntu-latest` is sufficient — none of these four steps need macOS, since nothing here builds a native iOS/Android binary.
- Node version should match whatever's confirmed working locally in this project (not independently re-verified here — check `.nvmrc` or the developer's actual local Node version before finalizing, since none is currently pinned in this repository).
- No secrets are required for these four steps — `expo export` doesn't need live Supabase credentials to bundle successfully (it needs `EXPO_PUBLIC_SUPABASE_URL`/`EXPO_PUBLIC_SUPABASE_ANON_KEY` to be *present*, per this project's existing `.env` pattern, but they don't need to point at a real project for a bundle-validation-only export — worth confirming with a dummy `.env` in the actual implementation step, not assumed here).

## Recommended rollout order

1. Implement the four-job pipeline above exactly as scoped (no lint, no tests) — smallest safe first step, matches "lightweight" intent.
2. Add ESLint configuration as a separate, standalone piece of work (not bundled into this CI plan), then add it as a fifth CI job once it exists and passes cleanly on the current codebase.
3. Once `docs/TEST_STRATEGY.md`'s first test suite lands, add a `test` job.
4. Only after the above are stable and trusted, consider whether any deployment step should ever be automated — treat this as a separate, explicit decision requiring its own approval, not a natural extension of this plan.

## Do not implement without instruction

Per this milestone's explicit scope, this document is a proposal only. No workflow file, no repository setting, and no branch-protection rule has been created or modified.
