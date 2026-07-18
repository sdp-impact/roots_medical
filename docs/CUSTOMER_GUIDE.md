# Customer Tracking Guide — Roots Medical Courier

**Version:** 1.1 (Phase 7.1 adds the "too many attempts" message, below)

This describes the experience for a **delivery recipient** — someone who received a tracking link, not a facility, courier, or admin user of the app itself.

## How you get access

Roots Medical Courier does not have customer accounts or a login for recipients. Instead, the facility or dispatch team that requested your delivery can share a secure **tracking link** with you (by text, email, or however they normally reach you). Opening that link shows you a read-only page for that one delivery — no sign-in required.

If you don't have a link, there is currently no other way to look up a delivery — there is no public search, and the app never confirms or denies whether a delivery exists for a link that doesn't work (see "If your link doesn't work," below).

## What the tracking page shows

- A short delivery reference.
- Current status, in plain language (e.g. "Out for delivery," not an internal code).
- The city/state the delivery is coming from and going to — not the exact street address.
- When it was requested, and (once complete) when it was delivered.
- Your courier's first name, once one is assigned.
- A progress timeline: requested → courier assigned → heading to pickup → picked up → out for delivery → delivered (or delayed/cancelled, if applicable).
- Once delivered: who signed for it (if provided) and confirmation that proof of delivery was recorded.

The page checks for updates automatically about every 20 seconds while it's open, and you can always pull down (or tap refresh) to check immediately.

## What the tracking page does not show

For privacy, the page deliberately does not show:

- The exact pickup or drop-off street address.
- Your courier's last name, phone number, or email.
- The delivery photo or the recipient's signature image — only that proof was recorded, not the images themselves.
- Any internal notes, IDs, or information about other deliveries.
- Any medical, patient, or prescription details beyond what's needed to identify the delivery itself.

## If your link doesn't work

You may see one of these messages:

- **"This tracking link is invalid or no longer available."** — the link doesn't match any delivery Roots Medical Courier has on file. Double-check you copied the whole link, or ask the sender to confirm it.
- **"This tracking link has been revoked and is no longer available."** — the sender turned this link off, usually because they issued a new one. Ask them for the current link.
- **"This tracking link has expired."** — links stop working automatically 30 days after they're issued. Ask the sender for a new one.
- **"Too many tracking attempts were made. Please wait a few minutes and try again."** — the page (or something using the same link) checked too many times in a short period. This resets on its own after a short wait; the page will start checking normally again automatically once it does — you don't need to do anything.

In every case, the page intentionally gives you the same kind of generic message rather than confirming details about what went wrong — this is a deliberate privacy/security choice, not a bug.

## A note on real-time updates

The page checks for new status roughly every 20 seconds while you have it open and the browser tab is in the foreground, rather than updating instantly the moment something changes. Checking pauses automatically if you switch to another tab or leave the page in the background, and resumes right away when you come back to it. If you want to see the very latest status right away, pull down to refresh (or reload the page in your browser).

## Privacy

This tracking link is meant for you. If you forward it to someone else, they'll be able to see the same limited information described above until the link is revoked or expires. If you believe a link was shared with the wrong person, contact the sender so they can revoke it and issue you a new one.
