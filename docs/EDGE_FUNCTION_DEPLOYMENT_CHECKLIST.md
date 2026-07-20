# Edge Function Deployment Checklist — `customer-tracking`

**Type:** Static audit only. No deployment was performed or attempted. This document exists because deployment is confirmed pending — see §1.

---

## 1. Deployment status

**Not deployed, in any session, to any environment, at any point in this project's history.** Confirmed by:
- `docs/ARCHITECTURE.md`'s own deployment guide states this explicitly ("this deployment guide... has not been exercised against a live, deployed project in this session").
- `docs/PHASE_8_REGRESSION_REPORT.md` Issue 1's root-cause analysis notes the function was "code-traced, never deployed or executed against a live Supabase project."
- No CI/CD pipeline exists (see `docs/CI_CD_PLAN.md`) that could have deployed it as a side effect.
- No `.env` or secrets file is committed to this repository (correctly — see §3), so there is no evidence of even a local deployment attempt having been configured.

**Practical consequence:** the public customer-tracking page (`app/track/[token].tsx`) is fully implemented, fully unit-reviewed, and calls this function by URL — but that URL will 404 or connection-fail against any real deployment until this function is actually pushed via the Supabase CLI. This is a genuine functional gap, not a cosmetic one: **the tracking feature does not work today in any live environment**, independent of anything else in this codebase being correct.

## 2. Environment variables / secrets

Read directly from `supabase/functions/customer-tracking/index.ts`:

| Variable | Required | Currently set? | Notes |
|---|---|---|---|
| `SUPABASE_URL` | Yes | **Auto-provided.** Every hosted Supabase Edge Function has this injected by the platform by default — no manual `supabase secrets set` needed for a deployed function. Must still be supplied manually for local `supabase functions serve` only. | Function fails closed (503, `SERVER_ERROR`) if missing — verified in code (line 145). |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | **Auto-provided.** Same as `SUPABASE_URL` — hosted Supabase Edge Functions have this injected by the platform by default for every project; it does not need to be set via `supabase secrets set`. (Corrected here — an earlier version of this document incorrectly listed this as something to set manually.) | Same fail-closed behavior. This is the one credential in this entire project with `service_role` privilege — see `docs/SECURITY_GUIDE.md`. Since it's platform-provided, there's no value for a developer to generate or paste; nothing to keep out of the repo here beyond the general rule that no secret is ever committed. |
| `TRACKING_IP_HMAC_SECRET` | Yes | **Project-specific — must be set manually.** Unknown whether already set; never committed to this repo (correctly). This is not a Supabase platform default; verified against the function source (`Deno.env.get('TRACKING_IP_HMAC_SECRET')`, `supabase/functions/customer-tracking/index.ts`) as a value this specific function invented and depends on. | Function fails closed if missing (line 145). Must be a high-entropy value generated once (`openssl rand -hex 32` per `docs/ARCHITECTURE.md`) and treated as a long-lived secret — rotating it silently resets all in-flight rate-limit state (documented, understood tradeoff, not a bug). |
| `ALLOWED_TRACKING_ORIGINS` | Effectively required | **Project-specific — must be set manually.** Also not a Supabase platform default — verified against the function source (`Deno.env.get('ALLOWED_TRACKING_ORIGINS')`) as an app-specific CORS allowlist this function alone defines and consumes. | Defaults to empty, which fails closed (no CORS origin allowed) if unset — must be set to the real production web origin before the feature is usable, per the code's own documented fail-closed design (line 30-31 comment). |

**Action required before deployment:** only two of the four values above are actually a manual action — `TRACKING_IP_HMAC_SECRET` and `ALLOWED_TRACKING_ORIGINS`. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically by the Supabase platform for every hosted Edge Function and require no `supabase secrets set` call. Confirm the two project-specific values are set correctly in the target project before deploying — this cannot be verified from the repository alone.

## 3. Secrets handling

🟢 **Correct as implemented.** No secret is committed anywhere in this repository — confirmed by the absence of any `.env` file in the repo (only referenced in `.gitignore`-style guidance in `docs/ARCHITECTURE.md`) and by direct inspection of `supabase/functions/customer-tracking/index.ts`, which reads every credential exclusively via `Deno.env.get(...)`, never a hard-coded literal. The service-role key and HMAC secret both stay server-side by construction; the function never returns either to a client under any code path (verified in the earlier Phase 7.1 audit, unchanged since).

## 4. Rate limiting

🟢 **Implemented, layered, and already reviewed in depth** (see `docs/BUSINESS_RULES.md`'s "Customer tracking abuse protection" section and `docs/PHASE_8_REGRESSION_REPORT.md`). Summary for this checklist's purposes:
- Rate-limit *evaluation* happens inside the database (`customer_get_delivery_tracking_internal()`), not in the Edge Function itself — the function's job is to derive the IP fingerprint and forward the request.
- Layered by IP-fingerprint volume, IP-fingerprint failure-cooldown, per-token volume, and escalating lockout tiers — all thresholds centralized in `customer_tracking_rate_limit_config()`.
- **Not yet tuned against real production traffic** — every threshold is a documented "initial default," per `docs/ROADMAP.md`. Not a blocker to deploying, but should be revisited once real usage data exists.

## 5. Authentication

🟢 **Correctly scoped.** The function itself requires no caller authentication (it's the public, anonymous tracking entry point by design — `verify_jwt = false` in `supabase/config.toml`, deliberately). Authorization for the *lookup* is entirely the opaque 64-character tracking token itself, validated server-side. The function's own call into Postgres uses the `service_role` key — the only credential in the project with that privilege, confirmed scoped to exactly this one function.

## 6. Logging

🟡 **Partial — present but minimal.** Every failure branch in `index.ts` calls `console.error(...)` with a descriptive, non-sensitive message (confirmed: no raw token is ever logged, per the file's own stated hard rule and verified by reading every `console.error` call site). Successful requests are not explicitly logged from the function itself — the authoritative attempt log lives in Postgres (`customer_tracking_access_attempts`, written by `log_customer_tracking_attempt()`), which is the correct source of truth for volume/outcome analysis (`admin_get_tracking_abuse_summary()` already exists for this). **Gap:** `console.error` output only surfaces via `supabase functions logs customer-tracking` — there is no external log aggregation, alerting, or retention policy configured (Supabase's own function-log retention window applies, not independently verified here).

## 7. Monitoring

🟡 **ACTION REQUIRED — nothing beyond ad hoc log inspection exists today.** No uptime check, no alert-on-error-rate, no dashboard beyond `admin_get_tracking_abuse_summary()` (which is a manual, admin-initiated query, not a passive monitor). For a Beta Readiness milestone (internal + limited external testers), this is likely acceptable — the traffic volume will be low and problems will surface via direct tester reports. Before wider release, recommend at minimum: a scheduled health-check hitting the function with a deliberately-invalid token (expects a stable 404/`INVALID_TOKEN`) to catch the function being fully down, distinct from a normal rejection.

## 8. Error handling

🟢 **Thorough, already verified in the Phase 7.1 audit and re-confirmed here by direct re-read.** Every code path — malformed JSON, oversized body, wrong content-type, wrong HTTP method, missing client IP, database RPC error, unexpected response shape, unhandled exception (the `catch` at the bottom) — returns a structured JSON error and an appropriate HTTP status, never an unhandled crash, never a raw Postgres/PostgREST error surfaced to the client (confirmed: the one place a Postgres error is touched, line 197, it's logged server-side via `console.error` and mapped to a generic `SERVER_ERROR`, never returned verbatim).

## 9. Timeout handling

🟡 **Not explicitly configured — relies on platform defaults.** No explicit timeout wrapper exists around the `supabase.rpc(...)` call in the function. Supabase Edge Functions (Deno Deploy-based) have their own platform-level execution timeout, and the underlying database call is itself bounded by Postgres's statement-level behavior plus the `pg_advisory_xact_lock` serialization documented in `docs/ARCHITECTURE.md` (which could, in a pathological high-concurrency-on-one-fingerprint scenario, cause a request to wait rather than fail fast). Not verified against a live load scenario — recommend confirming the platform's default timeout is acceptable, or adding an explicit `AbortController`-based timeout around the RPC call, during actual deployment testing rather than guessing at a value here.

---

## 10. Deployment prerequisites (from `docs/ARCHITECTURE.md`, restated here for this checklist's completeness)

1. Supabase CLI installed and authenticated (`supabase login`).
2. Project linked (`supabase link --project-ref <project-ref>`).
3. The two project-specific secrets set (`supabase secrets set TRACKING_IP_HMAC_SECRET=... ALLOWED_TRACKING_ORIGINS=...`) — values must come from you/the live Supabase project, not generated here. `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` do not need to be set — every hosted Supabase Edge Function has both injected automatically by the platform.
4. Deploy (`supabase functions deploy customer-tracking`).
5. Verify live with the documented `curl` smoke test (a malformed token should return 404 `INVALID_TOKEN` — confirms the function is reachable and talking to the database without needing a real tracking link).
6. Confirm `app/track/[token].tsx`'s client-side fetch URL actually points at the deployed function's real URL for the target environment (not verified in this session — worth a direct check against whatever `EXPO_PUBLIC_SUPABASE_URL` resolves to at build time).

## 11. Recommendation

Deployment is low-risk relative to the amount of prior review this function has already received (two full audit passes: Phase 7.1's original implementation review, and this session's re-confirmation) — the code itself is not the open question. The open questions are entirely operational: do the two project-specific secrets (`TRACKING_IP_HMAC_SECRET`, `ALLOWED_TRACKING_ORIGINS`) exist and hold correct values in the target project — `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` need no action, they're platform-provided — and has anyone actually run `supabase functions deploy` yet. This is squarely a "do it and verify with the documented curl command" task, not a "needs more design work" task — appropriate to schedule early in Beta Readiness, since the public tracking feature is otherwise complete and blocked on exactly this one step.
