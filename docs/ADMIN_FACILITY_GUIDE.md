# Admin & Facility User Guide — Roots Medical Courier

**Version:** 1.3 (Phase 8 adds exceptions, cancellation, availability, reporting, search/export, audit log, and SLA status, below)

## Facility users

### Requesting a delivery

From your Dashboard, tap **Request New Delivery**. Fill in pickup/drop-off details, item type, urgency, and any special instructions, then submit. Your request starts in **Requested** status until dispatch assigns a courier.

### Tracking a delivery

Open any delivery from your Dashboard or **Deliveries** list to see its current status, full pickup/drop-off detail, and the **Chain of Custody** timeline — every status change and assignment, timestamped.

Once a courier has completed the delivery, this same screen shows a **Proof of Delivery** section: the delivery photo(s) in a swipeable carousel, the recipient's signature, whether the courier confirmed completion, the recipient's name and any delivery notes if the courier provided them, and when the proof was captured and verified. Tap any photo or the signature to view it full-size, see its dimensions/file size/format, and download it. Images are shown via a short-lived secure link — if one shows as expired, it refreshes automatically on reload.

If a courier reports a problem, the delivery's status becomes **Exception** and the reason (with photo, if the courier attached one) appears on the delivery detail screen. If a delivery is cancelled, the cancellation reason appears there too.

You only ever see deliveries that belong to your own facility. Use the search bar at the top of your **Deliveries** list to find a specific delivery by reference, pickup name, or recipient name.

### Sharing a tracking link with the recipient

Every delivery's detail screen has a **Customer Tracking Link** section. Tap **Create Tracking Link** to generate a secure link, then **Copy Link** to share it (text, email, however you'd normally reach the recipient). The link works without the recipient needing an account — it shows them a simplified, read-only view of the delivery's status and progress, with no login required.

**The link is shown to you exactly once, right after you create or replace it.** If you navigate away without copying it, you cannot retrieve that same link again — you'd need to tap **Generate Replacement** to issue a new one (which immediately invalidates the old one, so don't do this unless you've actually lost it).

**Revoke** immediately disables the current link — useful if it was sent to the wrong person or you simply want to shut off access. **Generate Replacement** does the same thing but issues a working new link in the same step. Both ask for confirmation first. Links also expire automatically after 30 days.

## Admin / dispatch

### Dispatch Board

Live counts (active, requested, in progress, delivered today, exceptions, active couriers) and a recent-activity feed. Updates automatically as deliveries move through the system — no manual refresh needed, though pull-to-refresh always works too.

**Operations (Last 30 Days)** — below the live counts, a second row of KPI cards: cancelled count, exception rate, average delivery time, average pickup delay, on-time rate, courier utilization, and a live breakdown of Available/Busy/Offline courier counts. Below that, four charts (Completion Trend, Deliveries by Hour, Exceptions by Type, Courier Workload) and a Top Facilities list, all computed over the trailing 30 days. This section reloads with the rest of the dashboard on refresh.

### Assigning or reassigning a courier

Open a delivery from **All Deliveries** or the Dispatch Board, tap **Assign Courier** (or **Reassign Courier** if one is already assigned). Each courier in the picker shows their current availability (Available/Busy/Offline/Break). You can optionally add a reason before picking a courier — useful context for a reassignment ("original courier went on break," "closer to pickup"), but not required for a first-time assignment. This button disappears once a delivery is `delivered` or `cancelled` — there's nothing left to assign at that point.

Reassigning a delivery that already has a courier is recorded distinctly from a fresh assignment in the chain-of-custody timeline and the audit log, so you can see *that* it was reassigned (and why, if a reason was given), not just who's on it now. The courier who lost the assignment sees it drop off their Jobs list — this can take up to about 45 seconds if their app isn't otherwise refreshing sooner (a Realtime platform limitation, not a bug — see `ARCHITECTURE.md` if you're curious why). Assigning or reassigning automatically updates both couriers' availability.

### Handling exceptions

If a courier reports a problem (recipient unavailable, incorrect address, vehicle issue, etc.), the delivery's status becomes **Exception** and it appears on your dashboard's Exceptions count. Open the delivery to see the exception's type, the courier's notes, and a photo if one was attached.

Tap **Resolve & Resume** to close the exception and put the delivery back in motion at the stage it was at before the exception was reported (e.g. back to "En route to pickup" if that's where it was interrupted). There's no way to resolve an exception back into "Delivered" directly — the courier still has to complete the normal proof-of-delivery flow once the delivery is moving again.

### Cancelling a delivery

Tap **Cancel Delivery** on any delivery that isn't already delivered or cancelled. You must provide a reason — it's shown on the cancellation confirmation, recorded on the delivery's timeline, and visible to the facility on their own view of that delivery. **Cancellation cannot be undone.** There's no "un-cancel" — if the delivery should actually go out, the facility needs to submit a new request.

### Courier availability

Every courier in **Couriers** shows a row of availability pills (Available / Busy / Offline / Break) below their vehicle info — the highlighted one is their current status. Tap any other pill to override it (e.g. force a courier Offline at end of shift, or bring one back Available). You can set any courier to any of the four states at any time. **Busy is normally automatic** — the app sets it whenever a courier has an active delivery and clears it when they don't — so overriding it to something else will get corrected back to Busy the next time that courier's delivery load changes, if they still have an active delivery.

Couriers can put themselves on Break or set themselves back to Available from their own Profile screen; only you can set a courier Offline.

### Reviewing proof of delivery

Once a courier completes a delivery, its detail screen shows the same **Proof of Delivery** section described above for facility users — photos, signature, confirmation state, recipient name/notes, verified timestamp — plus, for admin specifically, the name of the courier who verified it (facility users see the verified timestamp but not the courier's name, since facility RLS doesn't resolve another user's profile). There's currently no way to reject or reopen a delivery based on proof review — if something looks wrong, that has to be handled outside the app for now (see `ROADMAP.md`).

### Customer tracking links

Works identically to the facility view described above — every delivery detail screen (admin or facility) has the same **Customer Tracking Link** section, with the same create/copy/revoke/regenerate controls.

### All Deliveries

Filterable by status (all/requested/assigned/in progress/delivered/exception). A search bar lets you find a delivery by reference, pickup/drop-off name, facility, or courier name. Date-range chips (Today/This Week/This Month/Custom) narrow the list further — Custom lets you type a start/end date. Sort chips reorder the list (Newest/Oldest/Priority/Scheduled Time/Completion Time). Each delivery card shows an SLA pill (On Track / Approaching SLA / SLA Exceeded) alongside its status when it's still active. Live-updates the same way the Dispatch Board does, including a small notification banner when a courier's status on a visible delivery changes.

**Export CSV / Export PDF** — exports exactly the deliveries currently visible (after your search/filter/sort), with the applied filters, the export time, and your email embedded in the file. CSV downloads directly (web) or opens your device's share sheet to save/send it (native). PDF opens the system print dialog, which includes a "Save as PDF" option on every platform.

### Audit Log

A new screen (link from the Dispatch Board) showing every Phase 8 administrative action — exceptions reported/resolved, cancellations, assignments/reassignments, availability changes, and logins — with who did it, when, and the before/after values where relevant. Filter by action text or entity type, and export the current view to CSV. Read-only: there's no way to edit or delete an audit entry from the app.

### Couriers

Lists every courier on file — contact info, vehicle, active/inactive status, current availability, current active-delivery count, and last known location timestamp (if the courier's device has ever reported one).

## Things that don't exist yet (see `ROADMAP.md`)

- Rejecting or disputing submitted proof of delivery.
- Invoicing (the schema supports it; no screen uses it yet).
- Configurable proof-of-delivery requirements per facility — every delivery currently requires the same photo + signature + confirmation.
- Authenticated customer accounts or a customer dashboard — customers only ever get the single-delivery tracking link described above.
- Customer-visible delivery photos — the tracking link shows only a "proof recorded" indicator, never the actual photos or signature.
- Configurable tracking-link expiry — every link expires 30 days after creation, with no override.
- Editing SLA thresholds from the app — they're seeded defaults, changeable only via direct database access.
- Notifications when an SLA is approaching or exceeded, or when an exception is reported — these are visible on-screen only this phase, nothing is pushed to anyone.
