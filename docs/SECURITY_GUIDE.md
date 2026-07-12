# Security Guide — Roots Medical Courier

**Version:** 1.1 (Phase 6.1 adds the retention policy and hardened proof controls, below)
**Cross-reference:** `ARCHITECTURE.md` (data access pattern), `BUSINESS_RULES.md` (data visibility), `DATABASE_API_REFERENCE.md` (RLS/RPC detail).

This is a summary of the security model as implemented, not a compliance certification. Copy throughout the app is deliberately "HIPAA-aware" / "privacy-conscious," never a HIPAA compliance claim — see the Phase 1 design guide.

## Core principle: RLS + server-authoritative RPCs, never the client

Nothing in this app trusts client-side state for an authorization or business-rule decision. Every table has Row Level Security enabled. Every write that needs validation beyond "can this row be touched" goes through a Postgres Function (RPC) that re-derives the caller's identity from `auth.uid()` and re-checks ownership/state itself — never from a parameter the client could lie about.

Concretely: a courier's own client-side UI hides actions it knows aren't valid (e.g. it won't show "Mark Picked Up" on a delivery that's already `delivered`), but that's a UX convenience. If a courier called the RPC directly with a forged request, they'd get the identical structured rejection the UI would have shown them — the server never assumes the UI already filtered anything.

## Identity resolution

Every RPC that needs to know "who is calling" resolves it via `auth.uid()` → `couriers.profile_id` (for courier RPCs) or an explicit `auth_role() = 'admin'` check (for admin RPCs). **No RPC accepts a courier ID, facility ID, or admin flag as a parameter that determines authorization** — those are always derived server-side from the authenticated session.

## Data visibility

See `BUSINESS_RULES.md` for the full breakdown. Summary: facility users see their own facility's data; couriers see their own assigned deliveries (and lose visibility the instant they're reassigned away); admins see everything. This is RLS, not route-hiding — changing a delivery ID in the URL gets you the same "not available" result the UI would have shown, whether you're on the courier, facility, or admin side.

## Proof-of-delivery specific controls (Phase 6)

- **Private Storage, always.** The `delivery-proofs` bucket is not public. Every file read is a signed URL generated on demand (5 minute expiry) — the database never stores a permanent public link, and `proof_files.storage_path` alone is useless without an authorized session generating a signed URL for it.
- **Path-embedded ownership.** Storage paths are `{deliveryId}/{proofType}/{uuid}.{ext}`. RLS on `storage.objects` parses the delivery id out of the path and checks it against the caller's own visible deliveries — the same rule as the `deliveries` table itself. No recipient name, phone number, or address ever appears in a path.
- **Upload path isn't trusted blindly.** `courier_create_proof_upload` authorizes a path *before* upload; `courier_finalize_proof_upload` re-validates everything and additionally confirms the object actually exists in `storage.objects` at that exact path before writing a `proof_files` row. A path that was never uploaded to is rejected (`UPLOAD_NOT_FOUND`), not trusted.
- **One courier cannot attach a file to another delivery.** `courier_finalize_proof_upload` checks the storage path's prefix matches `{deliveryId}/{proofType}/` for *this* call's delivery id — a client can't pass a path from delivery A while finalizing against delivery B (`PROOF_PATH_MISMATCH`).
- **The `delivered` bypass was closed.** Before Phase 6, `courier_update_delivery_status` allowed `en_route_to_dropoff → delivered` with no proof check at all. That transition was removed from that function; `courier_verify_proof_and_mark_delivered` is now the only path to `delivered`, and it always re-verifies photo/signature/confirmation against persisted rows, never a request parameter claiming they exist.
- **File validation is server-side.** MIME type (`image/jpeg`/`image/png` only) and file size (≤10MB) are enforced both in `courier_create_proof_upload`/`courier_finalize_proof_upload` (as `CHECK`-equivalent logic) and as actual `CHECK` constraints on the `proof_files` table — a row that violates either can't exist regardless of which code path tried to insert it.
- **Signature quality is enforced server-side (Phase 6.1).** `courier_finalize_proof_upload` requires stroke count / path length / bounding-box metrics for every signature and rejects (`SIGNATURE_TOO_SMALL`) both a too-small signature and a call that simply omits these inputs — fail closed, never "no data supplied means it's fine." The client's own identical check (`SignatureCaptureModal`) is a UX convenience only.
- **Storage integrity is re-verified immediately before completion (Phase 6.1).** `courier_verify_proof_and_mark_delivered` checks every proof file's Storage object still exists, still belongs to this delivery's path, and still matches its recorded MIME type/size — not just that a `proof_files` row exists. Any mismatch blocks completion (`PROOF_INTEGRITY_FAILED`).
- **Photo removal is time-boxed (Phase 6.1).** `courier_remove_proof_photo` only works while a delivery is still `en_route_to_dropoff` — i.e. before verification. Once `courier_verify_proof_and_mark_delivered` succeeds, no delete path exists for any proof file, of any type, for any role. This is enforced in the RPC itself (`DELIVERY_LOCKED`/`INVALID_DELIVERY_STATUS`), not just hidden in the UI.
- **A photo cap (10 per delivery) is enforced twice (Phase 6.1)** — once in `courier_finalize_proof_upload` (structured `PHOTO_LIMIT_REACHED` rejection) and once as a DB-level trigger (`proof_files_photo_limit`), the same defense-in-depth pattern used for MIME/size.

## Retention policy

**Current behavior:** proof files (`proof_files` rows and their Storage objects) are never deleted by the application once a delivery has been verified/marked delivered. The only delete path at all is `courier_remove_proof_photo`, and it is disabled the instant a delivery is verified. `proof_files.archived`/`archived_at` columns exist (Phase 6.1) as a reserved landing spot for a future archival workflow but are **not set by any code path today** — there is currently no way to archive, and no automatic cleanup of any kind.

**Recommended future policy** (not implemented — for the next phase that takes this on to design against):
- Define a retention window per the business's actual regulatory/operational requirement (this app's copy is deliberately "HIPAA-aware," not a compliance claim — see `PRD.md`/the Phase 1 design guide — so the real window should come from an actual compliance review, not a guess made here).
- Archival (`archived = true`, `archived_at = now()`) should be a distinct, explicitly audited admin-only action — never automatic deletion — and should still preserve the row and its metadata (only Storage objects past the window would ever be candidates for removal, and only after the retention window has definitively passed).
- Any future hard-deletion of a Storage object should be a deliberate, logged, admin-triggered operation (likely a scheduled Edge Function), never a client-callable RPC — this keeps the "proof files are never deleted by an ordinary user action" guarantee intact even as retention tooling is added.

## What is intentionally NOT implemented

- **Facial recognition, ID document capture, automated image analysis, biometric signature authentication** — not built, not planned without explicit product direction (see `ROADMAP.md`). This is a deliberate privacy stance, not an oversight.
- **EXIF metadata handling:** photos are compressed via `expo-image-manipulator` before upload, which as a side effect strips most EXIF metadata (including GPS coordinates, if present in the original capture) during re-encoding. This has not been independently verified byte-for-byte; treat it as a reasonable default, not a guarantee, until confirmed.
- **Duplicate-photo detection:** `proof_files.image_hash` (Phase 6.1) exists specifically to support this in a future phase but no detection logic reads it today — a duplicate or reused photo is not flagged or blocked.
- **Proof deletion:** no delete flow exists for finalized proof files, from any role. This is intentional — proof records must remain auditable after a delivery completes (see `BUSINESS_RULES.md`'s chain-of-custody section) — but means there is currently no way to remove a proof file even if content review determined it should be removed. A future phase would need an explicit, permissioned admin-only deletion path if that's ever required.

## Known limitations (see `ARCHITECTURE.md` and `ROADMAP.md` for full detail)

- Realtime (Postgres Changes) cannot signal a courier when they lose visibility of a delivery (reassigned away) — mitigated with periodic reconciliation, not eliminated. This is a Supabase platform constraint, not a security hole (the courier's RLS-permitted data never actually changes incorrectly; they just find out slightly late).
- Retaking a photo before finalizing leaves an orphaned, unreferenced object in Storage. It is not exposed anywhere in the app (nothing queries for it), but no cleanup job exists yet. Removing a photo via `courier_remove_proof_photo` (Phase 6.1) has the same tradeoff.
- The signature-quality thresholds (Phase 6.1) were chosen as reasonable defaults (≥1 stroke, ≥60px path length, ≥40px bounding-box diagonal) and statically verified against synthetic path data, not tuned against real recipient signatures on physical hardware — see `ROADMAP.md`.
