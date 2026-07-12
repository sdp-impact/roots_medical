# Admin & Facility User Guide — Roots Medical Courier

**Version:** 1.1 (Phase 6.1 updates the proof-of-delivery review section, below)

## Facility users

### Requesting a delivery

From your Dashboard, tap **Request New Delivery**. Fill in pickup/drop-off details, item type, urgency, and any special instructions, then submit. Your request starts in **Requested** status until dispatch assigns a courier.

### Tracking a delivery

Open any delivery from your Dashboard or **Deliveries** list to see its current status, full pickup/drop-off detail, and the **Chain of Custody** timeline — every status change and assignment, timestamped.

Once a courier has completed the delivery, this same screen shows a **Proof of Delivery** section: the delivery photo(s) in a swipeable carousel, the recipient's signature, whether the courier confirmed completion, the recipient's name and any delivery notes if the courier provided them, and when the proof was captured and verified. Tap any photo or the signature to view it full-size, see its dimensions/file size/format, and download it. Images are shown via a short-lived secure link — if one shows as expired, it refreshes automatically on reload.

You only ever see deliveries that belong to your own facility.

## Admin / dispatch

### Dispatch Board

Live counts (active, requested, in progress, delivered today, exceptions, active couriers) and a recent-activity feed. Updates automatically as deliveries move through the system — no manual refresh needed, though pull-to-refresh always works too.

### Assigning a courier

Open a delivery from **All Deliveries** or the Dispatch Board, tap **Assign Courier** (or **Reassign Courier** if one is already assigned), and pick from the list of active couriers. This button disappears once a delivery is `delivered` or `cancelled` — there's nothing left to assign at that point.

Reassigning a delivery that already has a courier is recorded distinctly from a fresh assignment in the chain-of-custody timeline, so you can see *that* it was reassigned, not just who's on it now. The courier who lost the assignment sees it drop off their Jobs list — this can take up to about 45 seconds if their app isn't otherwise refreshing sooner (a Realtime platform limitation, not a bug — see `ARCHITECTURE.md` if you're curious why).

### Reviewing proof of delivery

Once a courier completes a delivery, its detail screen shows the same **Proof of Delivery** section described above for facility users — photos, signature, confirmation state, recipient name/notes, verified timestamp — plus, for admin specifically, the name of the courier who verified it (facility users see the verified timestamp but not the courier's name, since facility RLS doesn't resolve another user's profile). There's currently no way to reject or reopen a delivery based on proof review — if something looks wrong, that has to be handled outside the app for now (see `ROADMAP.md`).

### All Deliveries

Filterable by status (all/requested/assigned/in progress/delivered/exception). Live-updates the same way the Dispatch Board does, including a small notification banner when a courier's status on a visible delivery changes.

### Couriers

Lists every courier on file — contact info, vehicle, active/inactive status, current active-delivery count, and last known location timestamp (if the courier's device has ever reported one).

## Things that don't exist yet (see `ROADMAP.md`)

- Cancelling a delivery from the UI.
- Rejecting or disputing submitted proof of delivery.
- Exception reporting (the schema supports it; no screen uses it yet).
- Invoicing (the schema supports it; no screen uses it yet).
- Configurable proof-of-delivery requirements per facility — every delivery currently requires the same photo + signature + confirmation.
