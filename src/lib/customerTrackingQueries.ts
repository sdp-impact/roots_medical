import { supabaseAnonKey, supabaseUrl } from './supabase';
import { DeliveryStatus } from '@/types/db';

// Customer-facing tracking data layer (Phase 7, hardened in Phase 7.1).
// Deliberately separate from courierQueries.ts/adminQueries.ts — this is
// the one module in the app whose calls can be made by a completely
// unauthenticated (anon) visitor.
//
// As of Phase 7.1, this calls the `customer-tracking` Edge Function
// (supabase/functions/customer-tracking) rather than a database RPC
// directly — Phase 7's original customer_get_delivery_tracking RPC is now
// revoked from anon/authenticated entirely (see
// supabase/migrations/0007_customer_tracking_rate_limits.sql). The Edge
// Function applies rate limiting/abuse protection before ever touching the
// database, and is called with a plain fetch() (not supabase-js's
// `functions.invoke`) so this module has full, explicit control over
// reading the HTTP status code and the `Retry-After` header on a 429 —
// see fetchDeliveryTracking below.
//
// Every function here follows the same defensive-normalization discipline
// as the rest of the app: the response body is untrusted input, validated
// field-by-field before use, and an unexpected shape becomes a generic
// error rather than a guessed default. Never log the raw token — every
// function below accepts it only as an opaque parameter passed straight
// into the request body, never interpolated into a log line, error
// message, or thrown Error.

export type CustomerTrackingEventType =
  | 'delivery_requested'
  | 'assigned'
  | 'courier_assigned'
  | 'en_route_to_pickup'
  | 'picked_up'
  | 'en_route_to_dropoff'
  | 'delivered'
  | 'exception_reported'
  | 'cancelled';

export interface CustomerTrackingEvent {
  type: CustomerTrackingEventType;
  label: string;
  occurredAt: string;
}

// Customer-safe labels — deliberately separate from deliveryEventLabel
// (src/lib/deliveryDisplay.ts), which uses operational language ("Courier
// reassigned", raw internal event names as a title-cased fallback) not
// appropriate for an external audience. Every key here matches an
// event_type the RPC actually filters to; anything else the RPC might
// return is dropped during normalization below rather than shown with a
// guessed label.
const CUSTOMER_EVENT_LABELS: Record<CustomerTrackingEventType, string> = {
  delivery_requested: 'Delivery requested',
  assigned: 'Courier assigned',
  courier_assigned: 'Courier assigned',
  en_route_to_pickup: 'Courier heading to pickup',
  picked_up: 'Package picked up',
  en_route_to_dropoff: 'Out for delivery',
  delivered: 'Delivered',
  exception_reported: 'Delivery delayed',
  cancelled: 'Delivery cancelled',
};

const CUSTOMER_STATUS_LABELS: Record<DeliveryStatus, string> = {
  requested: 'Requested',
  assigned: 'Courier assigned',
  en_route_to_pickup: 'Courier heading to pickup',
  picked_up: 'Package picked up',
  en_route_to_dropoff: 'Out for delivery',
  delivered: 'Delivered',
  exception: 'Delayed',
  cancelled: 'Cancelled',
};

export function customerStatusLabel(status: DeliveryStatus): string {
  return CUSTOMER_STATUS_LABELS[status] ?? 'Unknown';
}

export interface CustomerDeliveryTracking {
  deliveryReference: string;
  status: DeliveryStatus;
  pickupSummary: string | null;
  dropoffSummary: string | null;
  scheduledAt: string | null;
  estimatedArrivalAt: string | null;
  deliveredAt: string | null;
  courierDisplayName: string | null;
  timeline: CustomerTrackingEvent[];
  proofAvailable: boolean;
  recipientConfirmationName: string | null;
}

const KNOWN_STATUSES: DeliveryStatus[] = [
  'requested',
  'assigned',
  'en_route_to_pickup',
  'picked_up',
  'en_route_to_dropoff',
  'delivered',
  'exception',
  'cancelled',
];

function isKnownEventType(value: unknown): value is CustomerTrackingEventType {
  return typeof value === 'string' && value in CUSTOMER_EVENT_LABELS;
}

function normalizeTimeline(raw: unknown): CustomerTrackingEvent[] {
  if (!Array.isArray(raw)) return [];

  const events: CustomerTrackingEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (!isKnownEventType(record.type)) continue;
    if (typeof record.occurredAt !== 'string') continue;
    events.push({ type: record.type, label: CUSTOMER_EVENT_LABELS[record.type], occurredAt: record.occurredAt });
  }
  return events;
}

function normalizeTracking(raw: unknown): CustomerDeliveryTracking | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  if (typeof r.deliveryReference !== 'string') return null;
  if (typeof r.status !== 'string' || !KNOWN_STATUSES.includes(r.status as DeliveryStatus)) return null;
  if (r.pickupSummary !== null && typeof r.pickupSummary !== 'string') return null;
  if (r.dropoffSummary !== null && typeof r.dropoffSummary !== 'string') return null;
  if (r.scheduledAt !== null && typeof r.scheduledAt !== 'string') return null;
  if (r.estimatedArrivalAt !== null && typeof r.estimatedArrivalAt !== 'string') return null;
  if (r.deliveredAt !== null && typeof r.deliveredAt !== 'string') return null;
  if (r.courierDisplayName !== null && typeof r.courierDisplayName !== 'string') return null;
  if (typeof r.proofAvailable !== 'boolean') return null;
  if (r.recipientConfirmationName !== null && typeof r.recipientConfirmationName !== 'string') return null;

  return {
    deliveryReference: r.deliveryReference,
    status: r.status as DeliveryStatus,
    pickupSummary: r.pickupSummary as string | null,
    dropoffSummary: r.dropoffSummary as string | null,
    scheduledAt: r.scheduledAt as string | null,
    estimatedArrivalAt: r.estimatedArrivalAt as string | null,
    deliveredAt: r.deliveredAt as string | null,
    courierDisplayName: r.courierDisplayName as string | null,
    timeline: normalizeTimeline(r.timeline),
    proofAvailable: r.proofAvailable,
    recipientConfirmationName: r.recipientConfirmationName as string | null,
  };
}

export type CustomerTrackingErrorCode = 'INVALID_TOKEN' | 'REVOKED' | 'EXPIRED' | 'RATE_LIMITED';

const KNOWN_TRACKING_ERROR_CODES: CustomerTrackingErrorCode[] = [
  'INVALID_TOKEN',
  'REVOKED',
  'EXPIRED',
  'RATE_LIMITED',
];

function isKnownTrackingErrorCode(value: unknown): value is CustomerTrackingErrorCode {
  return typeof value === 'string' && (KNOWN_TRACKING_ERROR_CODES as string[]).includes(value);
}

export interface FetchDeliveryTrackingResult {
  tracking: CustomerDeliveryTracking | null;
  // A known, expected outcome (bad/revoked/expired link, or rate limited)
  // — never derived from parsing an error message, and deliberately the
  // ONLY thing the UI is allowed to brand as user-facing copy. See
  // app/track/[token].tsx for how each code maps to copy and polling
  // behavior.
  errorCode: CustomerTrackingErrorCode | null;
  // Only present when errorCode is 'RATE_LIMITED' — how long the caller
  // should wait before trying again, taken from the Edge Function's
  // Retry-After header. Always a positive integer when set.
  retryAfterSeconds: number | null;
  // Only set for a genuinely unexpected failure (network/shape/server) —
  // never shown verbatim to the visitor; the screen maps this to one
  // generic "couldn't load, try again" message, never a raw HTTP/Supabase/
  // Postgres error.
  error: string | null;
}

const TRACKING_FUNCTION_PATH = '/functions/v1/customer-tracking';

function unexpectedShapeResult(): FetchDeliveryTrackingResult {
  return {
    tracking: null,
    errorCode: null,
    retryAfterSeconds: null,
    error: 'Received an unexpected response shape from the customer-tracking function.',
  };
}

// Calls the customer-tracking Edge Function — the sole public entry point
// for tracking-link lookups as of Phase 7.1 (see the module comment above).
// Uses a plain fetch(), not supabase-js's `functions.invoke`, specifically
// so the Retry-After header on a 429 response is directly readable. Works
// whether or not the caller happens to have an active session — the token
// itself is the entire authorization credential, resolved and validated
// entirely server-side.
export async function fetchDeliveryTracking(token: string): Promise<FetchDeliveryTrackingResult> {
  if (!supabaseUrl || !supabaseAnonKey) {
    return { tracking: null, errorCode: null, retryAfterSeconds: null, error: 'Supabase is not configured.' };
  }

  let response: Response;
  try {
    response = await fetch(`${supabaseUrl}${TRACKING_FUNCTION_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
      },
      body: JSON.stringify({ token }),
    });
  } catch (err) {
    // Network failure — never logs the token, only the generic failure.
    return {
      tracking: null,
      errorCode: null,
      retryAfterSeconds: null,
      error: err instanceof Error ? err.message : 'Network request failed.',
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return unexpectedShapeResult();
  }

  if (!body || typeof body !== 'object') {
    return unexpectedShapeResult();
  }

  const record = body as Record<string, unknown>;

  if (response.status === 200 && record.success === true) {
    const tracking = normalizeTracking(record.tracking);
    if (!tracking) return unexpectedShapeResult();
    return { tracking, errorCode: null, retryAfterSeconds: null, error: null };
  }

  if (response.status === 429) {
    const headerValue = Number(response.headers.get('Retry-After'));
    const retryAfterSeconds = Number.isFinite(headerValue) && headerValue > 0 ? headerValue : 60;
    return { tracking: null, errorCode: 'RATE_LIMITED', retryAfterSeconds, error: null };
  }

  if (response.status === 404 && isKnownTrackingErrorCode(record.errorCode)) {
    return { tracking: null, errorCode: record.errorCode, retryAfterSeconds: null, error: null };
  }

  if (response.status === 400) {
    // Malformed token, rejected before any lookup — same customer-facing
    // treatment as an unrecognized one.
    return { tracking: null, errorCode: 'INVALID_TOKEN', retryAfterSeconds: null, error: null };
  }

  // 500/503/anything else unexpected — a genuine unexpected failure, never
  // shown verbatim.
  return {
    tracking: null,
    errorCode: null,
    retryAfterSeconds: null,
    error: `customer-tracking function returned an unexpected status (${response.status}).`,
  };
}
