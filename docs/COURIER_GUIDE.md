# Courier User Guide — Roots Medical Courier

**Version:** 1.1 (Phase 6.1 updates the proof-of-delivery section, below)

## Signing in

Sign in with the email/password provided by Roots Medical Courier dispatch. You'll land on **Jobs**.

## Jobs screen

- **Active Deliveries** — everything currently assigned to you, not yet delivered or cancelled.
- **Completed Deliveries** — your delivery history.
- Pull down to refresh manually at any time. The list also updates automatically when dispatch assigns or reassigns you a delivery — you'll see a brief highlight and a banner for a new assignment.
- If a delivery disappears from your Active list, it was either delivered by you, or reassigned to another courier by dispatch. Reassignment shows a banner ("Delivery reassigned") the next time the app checks in — this can take up to about 45 seconds if the app doesn't otherwise refresh sooner (e.g. by you navigating around).

## Progressing a delivery

Tap a delivery to open its detail screen. Depending on its current stage, you'll see one action:

| Current stage | Action |
|---|---|
| Assigned | **Accept & Start Pickup** |
| En route to pickup | **Mark Picked Up** |
| Picked up | **Start Delivery** |
| En route to drop-off | *(see "Completing a delivery" below — this stage works differently)* |

Each action shows a confirmation modal before it takes effect. There's no way to undo a step from the app — if you tap the wrong thing, contact dispatch.

## Completing a delivery (proof of delivery)

Once a delivery is **En Route to Drop-off**, the detail screen shows a **Proof of Delivery** section instead of a simple button. You cannot mark a delivery delivered without all three of:

1. **At least one delivery photo** (up to 10) — tap **Take Photo** (camera) or **Choose from Gallery**. You'll get a preview with **Retake** and **Use Photo** — nothing uploads until you tap **Use Photo**. Photos upload in the background one at a time; each shows as Queued → Uploading → done, or Retrying/Failed with a retry button if your connection drops mid-upload (it retries automatically a few times first). You can cancel a photo that's still waiting to upload. You can remove an already-uploaded photo (tap the × on its thumbnail) any time before you tap **Verify & Mark Delivered** — once the delivery is marked delivered, photos can no longer be removed by anyone.
2. **A recipient signature** — tap **Capture Signature**, have the recipient sign in the box, then **Save Signature**. A signature with little to no actual drawing is rejected with a message asking for a fuller signature — both immediately on your device and, independently, by the server. Capturing a new signature replaces the previous one — only the most recent counts.
3. **Your confirmation** — check the box: *"I confirm that this delivery was completed at the correct location and according to the delivery instructions."*

The checklist at the top of this section shows which of the three are done. **Verify & Mark Delivered** stays disabled until all three are complete — this isn't just a UI rule, the server independently re-checks all three (plus, as of this update, re-verifies your uploaded photos/signature are still intact in storage) before it will actually mark anything delivered, so there's no way to bypass it even if something goes wrong on your device.

You can also optionally fill in the recipient's name and any delivery notes before completing.

Tapping **Verify & Mark Delivered** shows one more confirmation ("Confirm delivery... This action cannot be undone by the courier") before it actually completes. Once it succeeds, the delivery moves to your Completed list.

**If a photo fails to upload:** it retries automatically a few times with a short pause in between; if it still fails, you'll see a **Failed** badge with a retry button — nothing is lost, you can retry or remove it and take another. **If a signature fails to upload:** you'll see a plain-language error and can retry — your signature isn't lost, only the upload attempt failed. **If you don't have a signal:** proof capture requires a connection; nothing about it works fully offline yet.

## Profile & signing out

Tap the profile icon (top right of Jobs) to open your **Profile**. It shows your name, email, phone, active delivery count, and account status.

**You cannot sign out while you have active deliveries.** Tapping **Sign Out** with active deliveries shows a message telling you how many, with a **Go to Jobs** shortcut. This is enforced by the server, not just the app — it can't be worked around by any client-side trick. Once your active count is zero, Sign Out works normally with a confirmation step.

## Things you can't do (by design)

- Cancel a delivery, or report a problem with one — contact dispatch instead; there's no in-app path for this yet.
- Sign in as a different role or see another courier's jobs.
- Skip a stage (e.g. go straight from "assigned" to "picked up") — the app and the server both only allow the next step in order.
- Mark a delivery delivered without photo + signature + confirmation, even if you're in a hurry.
