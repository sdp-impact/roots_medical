# Product Requirements — Roots Medical Courier

**Version:** 1.2 (Phase 6.1 hardening additions below; see `PHASE_HISTORY.md`)
**Status:** Living document, first written during Phase 5 (Real-Time Dispatch). Earlier phases (1–4) are reconstructed here retroactively from their implementation; nothing here should be read as having existed as written documentation before version 1.0.

## Product

Roots Medical Courier is a medical/business courier platform for Middle Georgia and Metro Atlanta, covering scheduled, on-demand, and STAT deliveries — lab specimens, prescriptions, medical supplies, documents. Brand promise: "Rooted in Health. Delivered with Care."

Positioning: premium clinical logistics software — calm, trustworthy, operationally clear. Not a consumer gig-delivery app.

## Roles

- **Facility user** — clinic/lab/pharmacy staff who request and track deliveries for their organization.
- **Courier** — an approved driver who is assigned deliveries, progresses them through pickup/drop-off, and views their own job queue.
- **Admin / dispatcher** — Roots Medical Courier operations staff who assign couriers, monitor the full delivery queue, and manage records.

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

## What's explicitly out of scope (through Phase 6.1)

Real-time GPS/background location tracking, turn-by-turn navigation, push notifications, courier earnings, route optimization, customer chat, a true online/offline presence system, proof rejection/dispute workflows, facial recognition, ID document capture, automated image analysis, OCR, fraud detection, offline/airplane-mode proof capture, and duplicate-photo detection (the `image_hash` column exists for this but no detection logic is implemented). See `ROADMAP.md`.
