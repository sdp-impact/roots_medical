import { supabase } from './supabase';
import { DeliveryItemType, DeliveryStatus, DeliveryUrgency } from '@/types/db';

// Mirrors the jsonb shape returned by courier_sign_out_precheck() in
// supabase/schema.sql. `accountActive` mirrors `couriers.active` — whether
// the courier's account is enabled, NOT whether they're currently online or
// accepting jobs. This schema has no live-availability column; do not
// present this field to users as "Online"/"Offline".
export interface CourierSignOutStatus {
  canSignOut: boolean;
  activeDeliveries: number;
  accountActive: boolean | null;
}

export interface CourierSignOutCheckResult {
  status: CourierSignOutStatus | null;
  error: string | null;
}

// The RPC returns jsonb, which supabase-js types as `any` — treat it as
// untrusted input and validate shape before trusting it for an auth
// decision. Anything that doesn't match becomes a normalization error
// rather than a guessed default.
function normalizeStatus(raw: unknown): CourierSignOutStatus | null {
  if (!raw || typeof raw !== 'object') return null;

  const record = raw as Record<string, unknown>;
  const activeDeliveries = record.activeDeliveries;
  const canSignOut = record.canSignOut;
  const accountActive = record.accountActive;

  if (typeof canSignOut !== 'boolean') return null;
  if (typeof activeDeliveries !== 'number' || !Number.isFinite(activeDeliveries) || activeDeliveries < 0) {
    return null;
  }
  if (accountActive !== null && typeof accountActive !== 'boolean') return null;

  return {
    canSignOut,
    activeDeliveries,
    accountActive: typeof accountActive === 'boolean' ? accountActive : null,
  };
}

// Calls the courier_sign_out_precheck() RPC, the authoritative server-side
// source of truth for this rule — it queries the real deliveries/couriers
// tables under a SECURITY DEFINER function keyed on auth.uid(), so it can't
// be spoofed by client-side state. This wrapper never inspects error
// message/detail text to decide the outcome; the "blocked" case is only
// ever represented as validated structured data in `status`.
export async function checkCourierSignOut(): Promise<CourierSignOutCheckResult> {
  const { data, error } = await supabase.rpc('courier_sign_out_precheck');

  if (error) {
    return { status: null, error: error.message };
  }

  const status = normalizeStatus(data);

  if (!status) {
    return { status: null, error: 'Received an unexpected response shape from courier_sign_out_precheck.' };
  }

  return { status, error: null };
}

// ---------------------------------------------------------------------------
// Courier jobs
// ---------------------------------------------------------------------------

// Curated, courier-facing projection of a `deliveries` row — see
// courier_get_assigned_deliveries() in supabase/schema.sql for the exact
// mapping. Deliberately excludes facility_id/requested_by/
// chain_of_custody_required (not needed by the courier UI) and
// pickup/dropoff lat/lng (the schema has no geocoding columns yet).
export interface CourierDelivery {
  id: string;
  status: DeliveryStatus;
  urgency: DeliveryUrgency;
  itemType: DeliveryItemType;
  itemDescription: string | null;
  pickupName: string;
  pickupAddress: string;
  pickupCity: string;
  pickupState: string;
  pickupZip: string;
  dropoffName: string;
  dropoffAddress: string;
  dropoffCity: string;
  dropoffState: string;
  dropoffZip: string;
  recipientName: string;
  recipientPhone: string;
  notes: string | null;
  scheduledAt: string | null;
  assignedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

const REQUIRED_STRING_FIELDS: (keyof CourierDelivery)[] = [
  'id',
  'pickupName',
  'pickupAddress',
  'pickupCity',
  'pickupState',
  'pickupZip',
  'dropoffName',
  'dropoffAddress',
  'dropoffCity',
  'dropoffState',
  'dropoffZip',
  'recipientName',
  'recipientPhone',
  'createdAt',
];

const NULLABLE_STRING_FIELDS: (keyof CourierDelivery)[] = [
  'itemDescription',
  'notes',
  'scheduledAt',
  'assignedAt',
  'pickedUpAt',
  'deliveredAt',
];

// The RPC returns jsonb — validate shape field-by-field before trusting it,
// same approach as normalizeStatus() above.
function normalizeCourierDelivery(raw: unknown): CourierDelivery | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  for (const key of REQUIRED_STRING_FIELDS) {
    if (typeof record[key] !== 'string') return null;
  }
  for (const key of NULLABLE_STRING_FIELDS) {
    if (record[key] !== null && typeof record[key] !== 'string') return null;
  }
  if (typeof record.status !== 'string') return null;
  if (typeof record.urgency !== 'string') return null;
  if (typeof record.itemType !== 'string') return null;

  return {
    id: record.id as string,
    status: record.status as DeliveryStatus,
    urgency: record.urgency as DeliveryUrgency,
    itemType: record.itemType as DeliveryItemType,
    itemDescription: record.itemDescription as string | null,
    pickupName: record.pickupName as string,
    pickupAddress: record.pickupAddress as string,
    pickupCity: record.pickupCity as string,
    pickupState: record.pickupState as string,
    pickupZip: record.pickupZip as string,
    dropoffName: record.dropoffName as string,
    dropoffAddress: record.dropoffAddress as string,
    dropoffCity: record.dropoffCity as string,
    dropoffState: record.dropoffState as string,
    dropoffZip: record.dropoffZip as string,
    recipientName: record.recipientName as string,
    recipientPhone: record.recipientPhone as string,
    notes: record.notes as string | null,
    scheduledAt: record.scheduledAt as string | null,
    assignedAt: record.assignedAt as string | null,
    pickedUpAt: record.pickedUpAt as string | null,
    deliveredAt: record.deliveredAt as string | null,
    createdAt: record.createdAt as string,
  };
}

export interface CourierDeliveriesResult {
  deliveries: CourierDelivery[];
  error: string | null;
}

// Fetches every delivery assigned to the authenticated courier via
// courier_get_assigned_deliveries() (see supabase/schema.sql) — the courier
// id is resolved server-side from auth.uid(), never supplied by the client.
export async function fetchCourierDeliveries(): Promise<CourierDeliveriesResult> {
  const { data, error } = await supabase.rpc('courier_get_assigned_deliveries');

  if (error) {
    return { deliveries: [], error: error.message };
  }

  if (!Array.isArray(data)) {
    return { deliveries: [], error: 'Received an unexpected response shape from courier_get_assigned_deliveries.' };
  }

  const deliveries: CourierDelivery[] = [];
  for (const row of data) {
    const normalized = normalizeCourierDelivery(row);
    if (!normalized) {
      return { deliveries: [], error: 'Received an unexpected response shape from courier_get_assigned_deliveries.' };
    }
    deliveries.push(normalized);
  }

  return { deliveries, error: null };
}

export interface CourierDeliveryDetailResult {
  delivery: CourierDelivery | null;
  error: string | null;
}

// Fetches a single delivery by id via the same RPC, filtered server-side to
// the caller's own courier record. An empty result means "doesn't exist, or
// isn't yours" — those are indistinguishable by design, and both should
// read to the UI as "not available," not as a system error (error stays
// null in that case; the caller treats delivery === null && error === null
// as the ownership/not-found case).
export async function fetchCourierDeliveryDetail(deliveryId: string): Promise<CourierDeliveryDetailResult> {
  const { data, error } = await supabase.rpc('courier_get_assigned_deliveries', {
    p_delivery_id: deliveryId,
  });

  if (error) {
    return { delivery: null, error: error.message };
  }

  if (!Array.isArray(data)) {
    return { delivery: null, error: 'Received an unexpected response shape from courier_get_assigned_deliveries.' };
  }

  if (data.length === 0) {
    return { delivery: null, error: null };
  }

  const normalized = normalizeCourierDelivery(data[0]);
  if (!normalized) {
    return { delivery: null, error: 'Received an unexpected response shape from courier_get_assigned_deliveries.' };
  }

  return { delivery: normalized, error: null };
}

// Stable, machine-readable rejection codes from courier_update_delivery_status().
// See the SQL comment in supabase/schema.sql for what each one means.
export type CourierDeliveryTransitionErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'INVALID_TRANSITION';

const KNOWN_ERROR_CODES: CourierDeliveryTransitionErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'INVALID_TRANSITION',
];

function isKnownErrorCode(value: unknown): value is CourierDeliveryTransitionErrorCode {
  return typeof value === 'string' && (KNOWN_ERROR_CODES as string[]).includes(value);
}

export interface CourierDeliveryTransitionResult {
  delivery: CourierDelivery | null;
  errorCode: CourierDeliveryTransitionErrorCode | null;
  // Only set for unexpected failures (network, unknown response shape) —
  // never used to represent an expected rejection. Never shown to the user
  // directly; callers map errorCode/error to their own friendly copy.
  error: string | null;
}

// Calls courier_update_delivery_status(), the sole path by which a courier
// can change a delivery's status (see the RLS note in supabase/schema.sql —
// couriers no longer have direct UPDATE rights on deliveries). Expected
// rejections come back as a structured errorCode, never by parsing a raised
// exception's message text.
export async function updateCourierDeliveryStatus(
  deliveryId: string,
  nextStatus: DeliveryStatus
): Promise<CourierDeliveryTransitionResult> {
  const { data, error } = await supabase.rpc('courier_update_delivery_status', {
    p_delivery_id: deliveryId,
    p_next_status: nextStatus,
  });

  if (error) {
    return { delivery: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      delivery: null,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_update_delivery_status.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    const normalized = normalizeCourierDelivery(record.delivery);
    if (!normalized) {
      return {
        delivery: null,
        errorCode: null,
        error: 'Received an unexpected response shape from courier_update_delivery_status.',
      };
    }
    return { delivery: normalized, errorCode: null, error: null };
  }

  if (record.success === false && isKnownErrorCode(record.errorCode)) {
    return { delivery: null, errorCode: record.errorCode, error: null };
  }

  return {
    delivery: null,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_update_delivery_status.',
  };
}
