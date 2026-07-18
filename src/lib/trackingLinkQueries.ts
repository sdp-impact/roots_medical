import { supabase } from './supabase';
import { DeliveryTrackingLink } from '@/types/db';

// Admin/facility-facing tracking-link management (Phase 7). Kept separate
// from customerTrackingQueries.ts (the anon-facing module) and from
// adminQueries.ts/deliveryQueries.ts — both admin and facility users can
// call these, and neither existing file is scoped to "both roles."
//
// The raw token is only ever present in create/regenerate's response, and
// only once — it is never re-derived, re-fetched, or logged anywhere after
// that. Do not log it, do not include it in analytics, do not persist it
// client-side beyond the in-memory state needed to show/copy it once.

export interface TrackingLinkStatus {
  id: string;
  revoked: boolean;
  revokedAt: string | null;
  expiresAt: string;
  createdAt: string;
  lastAccessedAt: string | null;
  accessCount: number;
}

function normalizeLinkStatus(row: DeliveryTrackingLink): TrackingLinkStatus {
  return {
    id: row.id,
    revoked: row.revoked,
    revokedAt: row.revoked_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    lastAccessedAt: row.last_accessed_at,
    accessCount: row.access_count,
  };
}

export interface FetchTrackingLinkStatusResult {
  link: TrackingLinkStatus | null;
  error: string | null;
}

// Direct PostgREST read — the delivery_tracking_links_select RLS policy
// already scopes this to admin (all) / facility (own facility), so no RPC
// is needed just to display current status. Returns the single most recent
// link (active or revoked) for this delivery, if any.
export async function fetchTrackingLinkStatus(deliveryId: string): Promise<FetchTrackingLinkStatusResult> {
  const { data, error } = await supabase
    .from('delivery_tracking_links')
    .select('*')
    .eq('delivery_id', deliveryId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    return { link: null, error: error.message };
  }

  if (!data) {
    return { link: null, error: null };
  }

  return { link: normalizeLinkStatus(data as DeliveryTrackingLink), error: null };
}

export type CreateTrackingLinkErrorCode = 'NOT_AUTHORIZED' | 'DELIVERY_NOT_FOUND' | 'ACTIVE_LINK_EXISTS';

const KNOWN_CREATE_ERROR_CODES: CreateTrackingLinkErrorCode[] = [
  'NOT_AUTHORIZED',
  'DELIVERY_NOT_FOUND',
  'ACTIVE_LINK_EXISTS',
];

function isKnownCreateErrorCode(value: unknown): value is CreateTrackingLinkErrorCode {
  return typeof value === 'string' && (KNOWN_CREATE_ERROR_CODES as string[]).includes(value);
}

export interface IssueTrackingLinkResult {
  token: string | null;
  expiresAt: string | null;
  errorCode: CreateTrackingLinkErrorCode | null;
  error: string | null;
}

// Returns the raw token exactly once — it cannot be retrieved again after
// this call returns (only its hash is ever persisted). The caller is
// responsible for showing/copying it immediately and not persisting it
// beyond that.
export async function createTrackingLink(deliveryId: string): Promise<IssueTrackingLinkResult> {
  const { data, error } = await supabase.rpc('create_delivery_tracking_link', { p_delivery_id: deliveryId });

  if (error) {
    return { token: null, expiresAt: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      token: null,
      expiresAt: null,
      errorCode: null,
      error: 'Received an unexpected response shape from create_delivery_tracking_link.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.token === 'string' && typeof record.expiresAt === 'string') {
    return { token: record.token, expiresAt: record.expiresAt, errorCode: null, error: null };
  }

  if (record.success === false && isKnownCreateErrorCode(record.errorCode)) {
    return { token: null, expiresAt: null, errorCode: record.errorCode, error: null };
  }

  return {
    token: null,
    expiresAt: null,
    errorCode: null,
    error: 'Received an unexpected response shape from create_delivery_tracking_link.',
  };
}

export type RevokeTrackingLinkErrorCode = 'NOT_AUTHORIZED' | 'DELIVERY_NOT_FOUND' | 'NO_ACTIVE_LINK';

const KNOWN_REVOKE_ERROR_CODES: RevokeTrackingLinkErrorCode[] = [
  'NOT_AUTHORIZED',
  'DELIVERY_NOT_FOUND',
  'NO_ACTIVE_LINK',
];

function isKnownRevokeErrorCode(value: unknown): value is RevokeTrackingLinkErrorCode {
  return typeof value === 'string' && (KNOWN_REVOKE_ERROR_CODES as string[]).includes(value);
}

export interface RevokeTrackingLinkResult {
  success: boolean;
  errorCode: RevokeTrackingLinkErrorCode | null;
  error: string | null;
}

export async function revokeTrackingLink(deliveryId: string): Promise<RevokeTrackingLinkResult> {
  const { data, error } = await supabase.rpc('revoke_delivery_tracking_link', { p_delivery_id: deliveryId });

  if (error) {
    return { success: false, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      success: false,
      errorCode: null,
      error: 'Received an unexpected response shape from revoke_delivery_tracking_link.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    return { success: true, errorCode: null, error: null };
  }

  if (record.success === false && isKnownRevokeErrorCode(record.errorCode)) {
    return { success: false, errorCode: record.errorCode, error: null };
  }

  return {
    success: false,
    errorCode: null,
    error: 'Received an unexpected response shape from revoke_delivery_tracking_link.',
  };
}

export type RegenerateTrackingLinkErrorCode = 'NOT_AUTHORIZED' | 'DELIVERY_NOT_FOUND';

const KNOWN_REGENERATE_ERROR_CODES: RegenerateTrackingLinkErrorCode[] = ['NOT_AUTHORIZED', 'DELIVERY_NOT_FOUND'];

function isKnownRegenerateErrorCode(value: unknown): value is RegenerateTrackingLinkErrorCode {
  return typeof value === 'string' && (KNOWN_REGENERATE_ERROR_CODES as string[]).includes(value);
}

export interface RegenerateTrackingLinkResult {
  token: string | null;
  expiresAt: string | null;
  errorCode: RegenerateTrackingLinkErrorCode | null;
  error: string | null;
}

// Atomically revokes the current active link (if any) and issues a new one
// — same "raw token returned exactly once" rule as createTrackingLink.
export async function regenerateTrackingLink(deliveryId: string): Promise<RegenerateTrackingLinkResult> {
  const { data, error } = await supabase.rpc('regenerate_delivery_tracking_link', { p_delivery_id: deliveryId });

  if (error) {
    return { token: null, expiresAt: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      token: null,
      expiresAt: null,
      errorCode: null,
      error: 'Received an unexpected response shape from regenerate_delivery_tracking_link.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.token === 'string' && typeof record.expiresAt === 'string') {
    return { token: record.token, expiresAt: record.expiresAt, errorCode: null, error: null };
  }

  if (record.success === false && isKnownRegenerateErrorCode(record.errorCode)) {
    return { token: null, expiresAt: null, errorCode: record.errorCode, error: null };
  }

  return {
    token: null,
    expiresAt: null,
    errorCode: null,
    error: 'Received an unexpected response shape from regenerate_delivery_tracking_link.',
  };
}
