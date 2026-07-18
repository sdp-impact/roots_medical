# Product Requirements — Roots Medical Courier

**Version:** 1.5 (Phase 8 operations/administration additions below; see `PHASE_HISTORY.md`)
**Status:** Living document, first written during Phase 5 (Real-Time Dispatch). Earlier phases (1–4) are reconstructed here retroactively from their implementation; nothing here should be read as having existed as written documentation before version 1.0.

## Product

Roots Medical Courier is a medical/business courier platform for Middle Georgia and Metro Atlanta, covering scheduled, on-demand, and STAT deliveries — lab specimens, prescriptions, medical supplies, documents. Brand promise: "Rooted in Health. Delivered with Care."

Positioning: premium clinical logistics software — calm, trustworthy, operationally clear. Not a consumer gig-delivery app.

## Roles

- **Facility user** — clinic/lab/pharmacy staff who request and track deliveries for their organization.
- **Courier** — an approved driver who is assigned deliveries, progresses them through pickup/drop-off, and views their own job queue.
- **Admin / dispatcher** — Roots Medical Courier operations staff who assign couriers, monitor the full delivery queue, and manage records.
- **Delivery recipient / customer** (Phase 7) — not an authenticated role. A recipient accesses a curated, read-only view of one delivery via a secure tracking link issued by an admin or facility user. See `BUSINESS_RULES.md` for why no customer account system exists yet.

## Core loop

1. Facility creates a delivery request.
2. Admin assigns (or reassigns) a courier.
3. Courier progresses the delivery: assigned → en route to pickup → picked up → en route to drop-off → delivered.
4. Facility and admin track status and the chain-of-custody timeline throughout.
5. Every status change and assignment is logged as a `delivery_events` row — the audit trail.

## Requirement IDs (Phase 5 additions)

These IDs are referenced from `PHASE_HISTORY.md` and the Phase 5 delivery report.

| ID | Requirement |
|---|---|
| RT-1 | Courier receives new/reassigned delivery assignments without a manual refresh. |
| RT-2 | Admin sees courier status progression (assigned → delivered) without a manual refresh. |
| RT-3 | Every operational status transition and assignment produces exactly one `delivery_events` row, written atomically with the state change. |
| RT-4 | Delivery detail timelines update live when a new event is created for that delivery. |
| RT-5 | Admin dashboard metrics reconcile automatically after relevant delivery changes, debounced. |
| RT-6 | In-app notification banners for operational events (new assignment, reassignment, cancellation, courier progress), deduplicated per session. |
| RT-7 | Realtime connection loss shows a non-blocking warning after a sustained outage; reconnect triggers one reconciliation refetch. |
| RT-8 | Pull-to-refresh and focus-refresh remain functional and are the fallback of record — realtime is an enhancement, not a replacement. |
| RT-9 | Realtime subscriptions are not a security boundary — RLS and server-authoritative RPCs remain the enforcement layer for every read and write reachable via a subscription. |

## Requirement IDs (Phase 6 additions)

| ID | Requirement |
|---|---|
| POD-1 | A courier may mark a delivery `delivered` only after the server confirms at least one delivery photo, a recipient signature, and explicit courier confirmation are all present — never a client-only flag. |
| POD-2 | Delivery photo capture (camera or gallery), with preview, retake, and compression before upload. |
| POD-3 | Recipient signature capture, exportable as PNG, with clear/retry, on a shared cross-platform (iOS/Android/web) drawing surface. |
| POD-4 | Proof files are stored in a private Storage bucket; every read is a short-lived signed URL, never a permanent public link. |
| POD-5 | Admin and facility users (within their existing delivery visibility) can review submitted proof — photos, signature, confirmation state, recipient name, notes, timestamps. |
| POD-6 | Every proof action (photo uploaded, signature captured, proof verified, delivered) produces a `delivery_events` row. |
| POD-7 | Proof-of-delivery completion integrates with Phase 5 realtime — admin/facility detail, courier Jobs (Active → Completed), and dashboard metrics all update without a manual refresh. |

## Requirement IDs (Phase 6.1 additions)

Phase 6.1 hardens the Phase 6 proof-of-delivery workflow for production readiness — it does not change the underlying business rule (photo + signature + confirmation, server-verified) and does not add new user-facing capability outside of proof handling itself.

| ID | Requirement |
|---|---|
| POD-8 | A delivery may carry 1–10 photos (previously unbounded in the UI, informally single-photo in practice); a courier can remove a photo they've uploaded, but only before the delivery is verified/marked delivered. |
| POD-9 | Photo uploads are queued and retried automatically (with backoff) on failure, rather than failing immediately on a poor connection; a courier can cancel an upload that hasn't started yet. |
| POD-10 | A recipient signature with too little actual drawing (near-empty scribble) is rejected, both as an immediate client-side check and as an authoritative server-side check — never client-trusted alone. |
| POD-11 | Immediately before marking a delivery delivered, the server re-validates every proof file's underlying Storage object (exists, MIME type matches, size matches, path belongs to this delivery) and fails closed if anything doesn't match. |
| POD-12 | Proof files are never deleted by the application once a delivery is verified — only a not-yet-verified photo can be removed (POD-8). A future retention/archival workflow is schema-ready (`archived`/`archived_at`) but not implemented. |
| POD-13 | Admin/facility proof review supports multiple photos (carousel), a full-size zoom/download view, and available capture metadata (dimensions, file size, format, capture/upload/verification timestamps). |

## Requirement IDs (Phase 7 additions)

Phase 7 adds a secure, read-only customer tracking experience on top of the existing delivery/courier/proof infrastructure. It does not add authenticated customer accounts, live GPS, or any notification delivery — see the non-goals list below.

| ID | Requirement |
|---|---|
| CX-1 | A delivery recipient can view one delivery's live status and timeline via a secure, high-entropy tracking link — no account or password required. |
| CX-2 | A tracking link exposes only a curated, customer-safe projection: reference, status, city/state-level pickup/dropoff summary, scheduled/delivered timestamps, courier first name, a filtered timeline, and (only once delivered) a proof-recorded indicator and recipient confirmation name. It never exposes internal IDs, full addresses, courier contact info, or the recipient signature/photos. |
| CX-3 | An invalid, revoked, or expired tracking link reveals no delivery information — a generic or category-specific "not available" message only, never confirming or denying that a given link ever existed. |
| CX-4 | Admin and facility users can create, revoke, and regenerate a delivery's tracking link from the existing delivery-detail screen; the raw link is shown exactly once, at issuance. |
| CX-5 | The tracking screen refreshes automatically (polling, not Postgres Changes realtime — see `ARCHITECTURE.md` for why) while open, with pull-to-refresh as a fallback. |
| CX-6 | Tracking pages are excluded from search-engine indexing and do not leak sensitive data via referrers, logs, or cached responses. |

## Requirement IDs (Phase 7.1 additions)

Phase 7.1 hardens the Phase 7 customer tracking entry point against automated guessing, scraping, and excessive requests. It does not change any Phase 7 customer-visible field, privacy rule, token format, expiry, or revocation behavior.

| ID | Requirement |
|---|---|
| CX-7 | The public tracking page reaches the database only through a rate-limited Edge Function gateway — the underlying database function is no longer directly callable by an anonymous client. |
| CX-8 | Repeated invalid-token attempts from the same origin trigger escalating cooldowns, then a temporary lockout — never an unbounded delay, always a structured, retriable response. |
| CX-9 | A single valid token cannot be polled beyond a bounded rate, independent of which IP address(es) are polling it. |
| CX-10 | Abuse-protection logging never stores the raw tracking token or the raw client IP address. |
| CX-11 | A normal tracking page's default 20-second polling never trips the configured rate limits. |

## Requirement IDs (Phase 8 additions)

Phase 8 adds operations/administration capability on top of Phases 1–7.1 — exceptions, cancellation, reassignment reasons, courier availability, an expanded operational dashboard, search/filter/export, KPI reporting, an audit log, and SLA monitoring. It does not redesign any completed phase or weaken any server-authoritative business rule established by them.

| ID | Requirement |
|---|---|
| OPS-1 | A courier can report a structured exception (type, required notes, optional photo) on any active delivery; the delivery moves to `exception` status and its prior status is preserved so it can resume correctly. |
| OPS-2 | Only an admin can resolve an exception, resuming the delivery at its correct prior in-flight status — never directly to `delivered`. |
| OPS-3 | Only an admin can cancel a delivery, and only with a required reason; cancellation is terminal — no undo. |
| OPS-4 | Reassigning a delivery to a different courier is recorded distinctly from a fresh assignment, optionally with a reason, on both the delivery's own timeline and the admin audit log. |
| OPS-5 | Couriers have a dispatch-facing availability status (Available/Busy/Offline/Break), independent of account-enabled status; `Busy` is always computed from active-delivery count, never set directly by any role. |
| OPS-6 | An admin can override any courier's availability to any of the four states; a courier can self-service only between Available and Break. |
| OPS-7 | The admin dashboard shows operational KPIs (completion/cancellation/exception rates, average delivery/pickup timing, on-time rate, courier utilization and availability breakdown) and charts (completion trend, deliveries by hour, exceptions by type, courier workload) over a rolling window. |
| OPS-8 | Admin and facility delivery lists support search (by reference, pickup/drop-off name, facility, or courier) and date-range filtering; the admin list additionally supports sort (newest/oldest/priority/scheduled/completion). |
| OPS-9 | Admin can export the currently filtered/sorted delivery list, and the audit log, to CSV or PDF — every export embeds the applied filters, a generation timestamp, and the exporting user. |
| OPS-10 | Every Phase 8 administrative action (exception report/resolve, cancellation, reassignment, availability change, login) is recorded in a general-purpose, admin-only, read-only audit log. |
| OPS-11 | Active deliveries show a green/yellow/red SLA status, derived from elapsed time against a per-urgency-tier threshold — a monitoring/display feature only this phase, no automatic escalation or notification. |

## What's explicitly out of scope

**Through Phase 7.1:** Real-time GPS/background location tracking, turn-by-turn navigation, push notifications, SMS/email delivery, courier earnings, route optimization, customer chat, customer payment processing, a true online/offline presence system, proof rejection/dispute workflows, facial recognition, ID document capture, automated image analysis, OCR, fraud detection, offline/airplane-mode proof capture, duplicate-photo detection (the `image_hash` column exists for this but no detection logic is implemented), authenticated customer accounts/dashboard, customer-visible proof photos/signature, AI delivery predictions, CAPTCHA, permanent account/IP blocking (all lockouts in Phase 7.1 are temporary and time-boxed), and external commercial rate-limiting services (Phase 7.1's rate limiting is implemented entirely in this project's own database + Edge Function, not a third-party service).

**Phase 8 explicitly adds to this list:** AI-assisted dispatch, route optimization, fleet/vehicle-maintenance management, billing/invoicing workflow (the `invoices` table remains schema-only, unused), payroll, inventory management, multi-tenant architecture, offline synchronization, customer-facing notifications (SLA/exception status changes are admin/courier-visible only this phase), and GPS-based navigation (the `exceptions.latitude`/`longitude` columns are a reserved placeholder, never populated by any Phase 8 UI). These belong to later phases. See `ROADMAP.md`.
