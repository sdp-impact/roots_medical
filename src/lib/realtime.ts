import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

export type RealtimeConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

interface BaseSubscribeOptions {
  onConnectionStateChange?: (state: RealtimeConnectionState) => void;
  debounceMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 400;

// Coalesces a burst of change events (e.g. one status transition touches
// both `deliveries` and `delivery_events`) into a single callback so a
// logical unit of work doesn't trigger repeated refetches.
function createDebouncer(callback: () => void, windowMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    notify: () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        callback();
      }, windowMs);
    },
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

function attachConnectionHandler(
  channel: RealtimeChannel,
  onConnectionStateChange: ((state: RealtimeConnectionState) => void) | undefined,
  onSubscribed: (() => void) | undefined
) {
  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') {
      onConnectionStateChange?.('connected');
      onSubscribed?.();
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      onConnectionStateChange?.('error');
    } else if (status === 'CLOSED') {
      onConnectionStateChange?.('disconnected');
    }
  });
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2);
}

// These helpers deliberately never insert or merge raw Postgres Changes
// payloads into UI state. Every callback is a plain `() => void` — a signal
// that "something relevant changed," not a promise of what changed. The
// caller re-runs its existing, already-normalized fetch function. This
// avoids maintaining a second payload-shaping code path that could drift
// from the RPC-based normalizers in courierQueries.ts/adminQueries.ts.
//
// Security note: none of these apply their own row-ownership filter beyond
// what's shown below. The tables' RLS policies (deliveries_select,
// delivery_events_select) are the actual security boundary — a filter
// string here is a convenience/volume reduction, never a substitute.

/**
 * Subscribes the authenticated courier to changes on their own visible
 * deliveries. No `filter` is applied — RLS ("deliveries_select") already
 * scopes visible rows to `assigned_courier_id = auth_courier_id()`, so this
 * relies on that single source of truth rather than duplicating the rule.
 *
 * Platform limitation: Postgres Changes evaluates row visibility against
 * the *new* row for INSERT/UPDATE. When a delivery is reassigned away from
 * this courier, the new row no longer matches their RLS policy, so **no
 * event is delivered to them at all** for that change — there is no way to
 * distinguish "reassigned away" from "nothing happened" using Postgres
 * Changes alone. `reconcileIntervalMs` bounds how stale that one specific
 * case can get: it re-runs `onChange` on a timer regardless of whether any
 * event arrived, so a reassignment-away is discovered within one interval
 * even in total silence. This is a documented mitigation, not a fix — the
 * underlying gap is a platform constraint.
 */
export function subscribeToCourierDeliveries(
  onChange: () => void,
  options: BaseSubscribeOptions & { reconcileIntervalMs?: number } = {}
): () => void {
  const debouncer = createDebouncer(onChange, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);

  const channel = supabase
    .channel(`courier-deliveries-${randomSuffix()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries' }, () => debouncer.notify());

  attachConnectionHandler(channel, options.onConnectionStateChange, onChange);

  const intervalId =
    options.reconcileIntervalMs && options.reconcileIntervalMs > 0
      ? setInterval(onChange, options.reconcileIntervalMs)
      : null;

  return () => {
    debouncer.cancel();
    if (intervalId) clearInterval(intervalId);
    supabase.removeChannel(channel);
  };
}

/**
 * Subscribes an admin to all delivery and delivery-event changes. No
 * `reconcileIntervalMs` mitigation is needed here: the admin RLS branch
 * (`auth_role() = 'admin'`) is unconditional, so an admin never loses
 * visibility of a row the way a courier or facility user can — every
 * change that matters to them produces a deliverable event.
 */
export function subscribeToAdminDeliveries(
  onChange: () => void,
  options: BaseSubscribeOptions = {}
): () => void {
  const debouncer = createDebouncer(onChange, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);

  const channel = supabase
    .channel(`admin-deliveries-${randomSuffix()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries' }, () => debouncer.notify())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_events' }, () => debouncer.notify());

  attachConnectionHandler(channel, options.onConnectionStateChange, onChange);

  return () => {
    debouncer.cancel();
    supabase.removeChannel(channel);
  };
}

/**
 * Subscribes to one delivery's own row and its chain-of-custody timeline —
 * for a delivery-detail screen (courier or admin). Pass `reconcileIntervalMs`
 * only for a courier-viewed screen; see subscribeToCourierDeliveries() for
 * why couriers (unlike admins) need the periodic fallback.
 */
export function subscribeToDeliveryEvents(
  deliveryId: string,
  onChange: () => void,
  options: BaseSubscribeOptions & { reconcileIntervalMs?: number } = {}
): () => void {
  const debouncer = createDebouncer(onChange, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);

  const channel = supabase
    .channel(`delivery-${deliveryId}-${randomSuffix()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'delivery_events', filter: `delivery_id=eq.${deliveryId}` },
      () => debouncer.notify()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'deliveries', filter: `id=eq.${deliveryId}` },
      () => debouncer.notify()
    );

  attachConnectionHandler(channel, options.onConnectionStateChange, onChange);

  const intervalId =
    options.reconcileIntervalMs && options.reconcileIntervalMs > 0
      ? setInterval(onChange, options.reconcileIntervalMs)
      : null;

  return () => {
    debouncer.cancel();
    if (intervalId) clearInterval(intervalId);
    supabase.removeChannel(channel);
  };
}
