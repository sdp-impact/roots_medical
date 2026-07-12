# Business Rules — Roots Medical Courier

**Version:** 1.0 (first written during Phase 5)

## Delivery status lifecycle

`delivery_status` enum: `requested`, `assigned`, `en_route_to_pickup`, `picked_up`, `en_route_to_dropoff`, `delivered`, `exception`, `cancelled`.

There is **no distinct "accepted" state** separate from `assigned` — when a courier is assigned, that is the acceptance point in this model. A courier's "Accept & Start Pickup" UI action performs the `assigned → en_route_to_pickup` transition in one step.

### Courier-driven transitions (enforced by `courier_update_delivery_status`)

Exactly this linear path, no others:

```
assigned → en_route_to_pickup → picked_up → en_route_to_dropoff → delivered
```

Rejected, with a stable machine-readable code, never a parsed error string:

- `NOT_A_COURIER` — caller has no `couriers` row.
- `DELIVERY_NOT_FOUND` — delivery doesn't exist, or isn't assigned to the caller (these are indistinguishable by design — a courier never learns whether an ID belongs to someone else or doesn't exist at all).
- `DELIVERY_LOCKED` — delivery is already `delivered` or `cancelled`.
- `INVALID_TRANSITION` — requested transition isn't the single legal next step from the current status (covers skipped, reversed, and sideways moves).

A courier cannot cancel a delivery or report an exception in the current implementation (see `ROADMAP.md`) — those remain admin/facility-only actions today.

### Admin-driven transitions

Admin can assign or reassign a courier at any point before `delivered`/`cancelled` (`admin_assign_courier_to_delivery`, `DELIVERY_LOCKED` rejects otherwise). Assigning to a `requested` delivery bumps its status to `assigned`; reassigning an already-in-progress delivery preserves its current status and only changes `assigned_courier_id`.

## "Active" vs. "completed" — the one rule three places depend on

**A delivery is active if `status NOT IN ('delivered', 'cancelled')`.** This exact rule is implemented independently in three places and must be kept in sync if the terminal-status set ever changes:

1. `courier_sign_out_precheck()` (SQL) — a courier cannot sign out while they have one or more active deliveries.
2. `ACTIVE_DELIVERY_STATUSES` (`src/lib/deliveryDisplay.ts`, TypeScript) — drives the Active/Completed grouping on the courier Jobs screen and the "active" stat on every dashboard.
3. `courier_get_assigned_deliveries()` / `courier_update_delivery_status()` (SQL) — the `for update` lock and transition checks key off the same terminal set.

If a new terminal status is ever added to the enum, all three must be updated together — there is no single source of truth enforced by the type system across the SQL/TypeScript boundary; this is a documented risk, not an automated guarantee.

## Sign-out gate

A courier cannot sign out while `activeDeliveries > 0` (per the rule above). This is enforced **server-side** in `courier_sign_out_precheck()` — the client's pre-tap check is a UX convenience, not the security boundary; the RPC is the source of truth and cannot be bypassed by client-side state manipulation. `accountActive` (mirrors `couriers.active`) reflects whether the courier's account is enabled, **not** live availability — the schema has no online/offline column, and this field must never be labeled "Online"/"Offline" in UI copy.

## Chain of custody

Every assignment and every status transition writes exactly one `delivery_events` row, atomically with the state change (same RPC call = same Postgres transaction). This is the audit trail: `event_type`, `status`, `actor_profile_id`, `notes`, `created_at`. Reassignment is recorded distinctly from a fresh assignment (`courier_reassigned` vs. `courier_assigned`) so the audit trail shows *why* an assignment changed, not just that it did.

## Data visibility (who can see what)

- **Facility user** — their own facility's deliveries only (`facility_id = auth_facility_id()`).
- **Courier** — deliveries currently assigned to them only (`assigned_courier_id = auth_courier_id()`). Once reassigned away, they lose visibility — including of that delivery's future `delivery_events`.
- **Admin** — everything, unconditionally.

This is enforced by RLS on every table, not by UI route-hiding — a courier changing a delivery ID in the URL, or calling an RPC directly, gets the same "not available" result the UI would have shown them.
