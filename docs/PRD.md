# Product Requirements — Roots Medical Courier

**Version:** 1.0
**Status:** Living document, first written during Phase 5 (Real-Time Dispatch). Earlier phases (1–4) are reconstructed here retroactively from their implementation; nothing here should be read as having existed as written documentation before this version.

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

## What's explicitly out of scope (through Phase 5)

Real-time GPS/background location tracking, turn-by-turn navigation, proof-of-delivery photos/signatures, push notifications, courier earnings, route optimization, customer chat, and a true online/offline presence system. See `ROADMAP.md`.
