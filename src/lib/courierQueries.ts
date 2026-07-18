import { supabase } from './supabase';
import { CourierAvailabilityStatus, DeliveryItemType, DeliveryStatus, DeliveryUrgency, ExceptionType } from '@/types/db';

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

// ---------------------------------------------------------------------------
// Proof of delivery
// ---------------------------------------------------------------------------
//
// A courier may only mark a delivery 'delivered' once the server has
// confirmed proof requirements are met — see
// courier_verify_proof_and_mark_delivered() in supabase/schema.sql. Every
// function below wraps one RPC and normalizes its jsonb response the same
// defensive way as the rest of this file: validate shape field-by-field,
// never trust it blindly, never parse error message text to decide an
// expected outcome.

// Reuses the existing proof_file_type enum values ('photo'/'signature')
// rather than introducing new ones — they already mean exactly what this
// workflow needs. ('document'/'scan' exist on the DB enum for other
// purposes and are intentionally not valid here.)
export type DeliveryProofType = 'photo' | 'signature';

export const PROOF_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png'] as const;
export type ProofMimeType = (typeof PROOF_ALLOWED_MIME_TYPES)[number];
export const PROOF_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB, mirrors the SQL check constraint

export function isAllowedProofMimeType(mimeType: string): mimeType is ProofMimeType {
  return (PROOF_ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function isAllowedProofFileSize(fileSizeBytes: number): boolean {
  return Number.isFinite(fileSizeBytes) && fileSizeBytes > 0 && fileSizeBytes <= PROOF_MAX_FILE_SIZE_BYTES;
}

export type ProofFileOrientation = 'portrait' | 'landscape' | 'square';

export interface DeliveryProofFile {
  id: string;
  deliveryId: string;
  proofType: DeliveryProofType;
  storagePath: string;
  mimeType: string;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  orientation: ProofFileOrientation | null;
  imageHash: string | null;
  capturedAt: string;
  createdAt: string;
}

function normalizeProofFile(raw: unknown): DeliveryProofFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  if (typeof r.id !== 'string') return null;
  if (typeof r.deliveryId !== 'string') return null;
  if (r.proofType !== 'photo' && r.proofType !== 'signature') return null;
  if (typeof r.storagePath !== 'string') return null;
  if (typeof r.mimeType !== 'string') return null;
  if (typeof r.fileSizeBytes !== 'number' || !Number.isFinite(r.fileSizeBytes)) return null;
  if (r.width !== null && r.width !== undefined && typeof r.width !== 'number') return null;
  if (r.height !== null && r.height !== undefined && typeof r.height !== 'number') return null;
  if (r.orientation !== null && r.orientation !== undefined && r.orientation !== 'portrait' && r.orientation !== 'landscape' && r.orientation !== 'square') {
    return null;
  }
  if (r.imageHash !== null && r.imageHash !== undefined && typeof r.imageHash !== 'string') return null;
  if (typeof r.capturedAt !== 'string') return null;
  if (typeof r.createdAt !== 'string') return null;

  return {
    id: r.id,
    deliveryId: r.deliveryId,
    proofType: r.proofType,
    storagePath: r.storagePath,
    mimeType: r.mimeType,
    fileSizeBytes: r.fileSizeBytes,
    width: (r.width as number | undefined) ?? null,
    height: (r.height as number | undefined) ?? null,
    orientation: (r.orientation as ProofFileOrientation | undefined) ?? null,
    imageHash: (r.imageHash as string | undefined) ?? null,
    capturedAt: r.capturedAt,
    createdAt: r.createdAt,
  };
}

export interface DeliveryProofStatus {
  deliveryId: string;
  photoCount: number;
  hasSignature: boolean;
  courierConfirmed: boolean;
  canMarkDelivered: boolean;
  recipientName: string | null;
  deliveryNotes: string | null;
}

function normalizeProofStatus(raw: unknown): DeliveryProofStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  if (typeof r.deliveryId !== 'string') return null;
  if (typeof r.photoCount !== 'number' || !Number.isFinite(r.photoCount) || r.photoCount < 0) return null;
  if (typeof r.hasSignature !== 'boolean') return null;
  if (typeof r.courierConfirmed !== 'boolean') return null;
  if (typeof r.canMarkDelivered !== 'boolean') return null;
  if (r.recipientName !== null && typeof r.recipientName !== 'string') return null;
  if (r.deliveryNotes !== null && typeof r.deliveryNotes !== 'string') return null;

  return {
    deliveryId: r.deliveryId,
    photoCount: r.photoCount,
    hasSignature: r.hasSignature,
    courierConfirmed: r.courierConfirmed,
    canMarkDelivered: r.canMarkDelivered,
    recipientName: r.recipientName,
    deliveryNotes: r.deliveryNotes,
  };
}

export interface DeliveryProofStatusResult {
  status: DeliveryProofStatus | null;
  error: string | null;
}

// A null status with no error means "not found or not yours" — same
// convention as fetchCourierDeliveryDetail(); the RPC returns SQL NULL
// rather than a structured rejection for that case.
export async function fetchDeliveryProofStatus(deliveryId: string): Promise<DeliveryProofStatusResult> {
  const { data, error } = await supabase.rpc('courier_get_delivery_proof_status', {
    p_delivery_id: deliveryId,
  });

  if (error) {
    return { status: null, error: error.message };
  }

  if (data === null) {
    return { status: null, error: null };
  }

  const status = normalizeProofStatus(data);
  if (!status) {
    return { status: null, error: 'Received an unexpected response shape from courier_get_delivery_proof_status.' };
  }

  return { status, error: null };
}

export interface DeliveryProofFilesResult {
  photos: DeliveryProofFile[];
  signature: DeliveryProofFile | null;
  error: string | null;
}

// The maximum number of delivery photos a single delivery may have — mirrors
// the enforce_proof_photo_limit() trigger and the RPC-level count check in
// courier_finalize_proof_upload() (see supabase/schema.sql).
export const MAX_DELIVERY_PHOTOS = 10;

// Direct PostgREST read, not an RPC — the existing "proof_files_select" RLS
// policy already permits the assigned courier to read their own delivery's
// proof rows, so no extra server-side logic is needed just to list them.
// Ordered by created_at ascending, i.e. upload order — both the courier's
// own screen and admin/facility review rely on this for chronological
// display.
export async function fetchDeliveryProofFiles(deliveryId: string): Promise<DeliveryProofFilesResult> {
  const { data, error } = await supabase
    .from('proof_files')
    .select('id, delivery_id, file_type, storage_path, mime_type, file_size_bytes, width, height, orientation, image_hash, captured_at, created_at')
    .eq('delivery_id', deliveryId)
    .order('created_at', { ascending: true });

  if (error) {
    return { photos: [], signature: null, error: error.message };
  }

  const rows = (data ?? []) as Array<{
    id: string;
    delivery_id: string;
    file_type: string;
    storage_path: string;
    mime_type: string | null;
    file_size_bytes: number | null;
    width: number | null;
    height: number | null;
    orientation: string | null;
    image_hash: string | null;
    captured_at: string;
    created_at: string;
  }>;

  const mapped: DeliveryProofFile[] = rows
    .filter((row): row is typeof row & { file_type: DeliveryProofType } => row.file_type === 'photo' || row.file_type === 'signature')
    .map((row) => ({
      id: row.id,
      deliveryId: row.delivery_id,
      proofType: row.file_type,
      storagePath: row.storage_path,
      mimeType: row.mime_type ?? '',
      fileSizeBytes: row.file_size_bytes ?? 0,
      width: row.width,
      height: row.height,
      orientation:
        row.orientation === 'portrait' || row.orientation === 'landscape' || row.orientation === 'square'
          ? row.orientation
          : null,
      imageHash: row.image_hash,
      capturedAt: row.captured_at,
      createdAt: row.created_at,
    }));

  return {
    photos: mapped.filter((proof) => proof.proofType === 'photo'),
    signature: mapped.find((proof) => proof.proofType === 'signature') ?? null,
    error: null,
  };
}

export type ProofUploadErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'INVALID_DELIVERY_STATUS'
  | 'INVALID_FILE_TYPE'
  | 'FILE_TOO_LARGE';

const KNOWN_UPLOAD_ERROR_CODES: ProofUploadErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'INVALID_DELIVERY_STATUS',
  'INVALID_FILE_TYPE',
  'FILE_TOO_LARGE',
];

function isKnownUploadErrorCode(value: unknown): value is ProofUploadErrorCode {
  return typeof value === 'string' && (KNOWN_UPLOAD_ERROR_CODES as string[]).includes(value);
}

export interface CreateProofUploadResult {
  storagePath: string | null;
  errorCode: ProofUploadErrorCode | null;
  error: string | null;
}

// Authorizes a storage path before the client uploads to it. The path is
// scoped to this delivery/proof type; storage RLS independently enforces
// the same ownership rule when the actual upload happens.
export async function createProofUpload(
  deliveryId: string,
  proofType: DeliveryProofType,
  mimeType: string,
  fileSizeBytes: number
): Promise<CreateProofUploadResult> {
  const { data, error } = await supabase.rpc('courier_create_proof_upload', {
    p_delivery_id: deliveryId,
    p_proof_type: proofType,
    p_mime_type: mimeType,
    p_file_size_bytes: fileSizeBytes,
  });

  if (error) {
    return { storagePath: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      storagePath: null,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_create_proof_upload.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.storagePath === 'string') {
    return { storagePath: record.storagePath, errorCode: null, error: null };
  }

  if (record.success === false && isKnownUploadErrorCode(record.errorCode)) {
    return { storagePath: null, errorCode: record.errorCode, error: null };
  }

  return {
    storagePath: null,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_create_proof_upload.',
  };
}

export type ProofFinalizeErrorCode =
  | ProofUploadErrorCode
  | 'UPLOAD_NOT_FOUND'
  | 'PROOF_PATH_MISMATCH'
  | 'INVALID_METADATA'
  | 'PHOTO_LIMIT_REACHED'
  | 'SIGNATURE_TOO_SMALL';

const KNOWN_FINALIZE_ERROR_CODES: ProofFinalizeErrorCode[] = [
  ...KNOWN_UPLOAD_ERROR_CODES,
  'UPLOAD_NOT_FOUND',
  'PROOF_PATH_MISMATCH',
  'INVALID_METADATA',
  'PHOTO_LIMIT_REACHED',
  'SIGNATURE_TOO_SMALL',
];

// Signature quality-validation inputs, computed client-side from the
// captured stroke paths (see SignatureCaptureModal) and re-checked
// server-side in courier_finalize_proof_upload() — the client-side check is
// a UX convenience only, never the actual gate. Required for every
// signature finalize call; omitted entirely for photos.
export interface SignatureQualityMetrics {
  strokeCount: number;
  pathLength: number;
  bboxWidth: number;
  bboxHeight: number;
}

// Optional photo metadata, bounds-validated server-side but not
// independently re-derived (see the SQL comment on
// courier_finalize_proof_upload()). Omitted entirely for signatures other
// than width/height, which the canvas always knows exactly.
export interface ProofFileMetadata {
  width?: number;
  height?: number;
  imageHash?: string;
}

function isKnownFinalizeErrorCode(value: unknown): value is ProofFinalizeErrorCode {
  return typeof value === 'string' && (KNOWN_FINALIZE_ERROR_CODES as string[]).includes(value);
}

export interface FinalizeProofUploadResult {
  proof: DeliveryProofFile | null;
  errorCode: ProofFinalizeErrorCode | null;
  error: string | null;
}

// Persists the proof_files row after the client has successfully uploaded
// to the authorized path. The server re-verifies the object actually
// exists in storage — a path that was never uploaded to is rejected
// (UPLOAD_NOT_FOUND), not trusted. `metadata` and `signatureQuality` are
// both optional-in-the-type-system but the server treats a signature
// finalize call with no signatureQuality as an automatic SIGNATURE_TOO_SMALL
// rejection (fail closed) — see the SQL comment on
// courier_finalize_proof_upload().
export async function finalizeProofUpload(
  deliveryId: string,
  proofType: DeliveryProofType,
  storagePath: string,
  mimeType: string,
  fileSizeBytes: number,
  metadata?: ProofFileMetadata,
  signatureQuality?: SignatureQualityMetrics
): Promise<FinalizeProofUploadResult> {
  const { data, error } = await supabase.rpc('courier_finalize_proof_upload', {
    p_delivery_id: deliveryId,
    p_proof_type: proofType,
    p_storage_path: storagePath,
    p_mime_type: mimeType,
    p_file_size_bytes: fileSizeBytes,
    p_width: metadata?.width ?? null,
    p_height: metadata?.height ?? null,
    p_image_hash: metadata?.imageHash ?? null,
    p_stroke_count: signatureQuality?.strokeCount ?? null,
    p_path_length: signatureQuality?.pathLength ?? null,
    p_bbox_width: signatureQuality?.bboxWidth ?? null,
    p_bbox_height: signatureQuality?.bboxHeight ?? null,
  });

  if (error) {
    return { proof: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      proof: null,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_finalize_proof_upload.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    const proof = normalizeProofFile(record.proof);
    if (!proof) {
      return {
        proof: null,
        errorCode: null,
        error: 'Received an unexpected response shape from courier_finalize_proof_upload.',
      };
    }
    return { proof, errorCode: null, error: null };
  }

  if (record.success === false && isKnownFinalizeErrorCode(record.errorCode)) {
    return { proof: null, errorCode: record.errorCode, error: null };
  }

  return {
    proof: null,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_finalize_proof_upload.',
  };
}

export type VerifyDeliveryErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'INVALID_DELIVERY_STATUS'
  | 'PHOTO_REQUIRED'
  | 'SIGNATURE_REQUIRED'
  | 'COURIER_CONFIRMATION_REQUIRED'
  | 'PROOF_INTEGRITY_FAILED';

const KNOWN_VERIFY_ERROR_CODES: VerifyDeliveryErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'INVALID_DELIVERY_STATUS',
  'PHOTO_REQUIRED',
  'SIGNATURE_REQUIRED',
  'COURIER_CONFIRMATION_REQUIRED',
  'PROOF_INTEGRITY_FAILED',
];

function isKnownVerifyErrorCode(value: unknown): value is VerifyDeliveryErrorCode {
  return typeof value === 'string' && (KNOWN_VERIFY_ERROR_CODES as string[]).includes(value);
}

export interface VerifyProofResult {
  delivery: CourierDelivery | null;
  errorCode: VerifyDeliveryErrorCode | null;
  error: string | null;
}

// The sole atomic path from 'en_route_to_dropoff' to 'delivered'. Bundles
// the confirmation checkbox's value into the same server call that performs
// the transition — see the ConfirmModal usage on the delivery detail screen
// for why this is one call rather than "confirm" then "complete" as two.
export async function verifyProofAndMarkDelivered(
  deliveryId: string,
  courierConfirmed: boolean,
  recipientName?: string | null,
  deliveryNotes?: string | null
): Promise<VerifyProofResult> {
  const { data, error } = await supabase.rpc('courier_verify_proof_and_mark_delivered', {
    p_delivery_id: deliveryId,
    p_courier_confirmed: courierConfirmed,
    p_recipient_name: recipientName ?? null,
    p_delivery_notes: deliveryNotes ?? null,
  });

  if (error) {
    return { delivery: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      delivery: null,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_verify_proof_and_mark_delivered.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    const normalized = normalizeCourierDelivery(record.delivery);
    if (!normalized) {
      return {
        delivery: null,
        errorCode: null,
        error: 'Received an unexpected response shape from courier_verify_proof_and_mark_delivered.',
      };
    }
    return { delivery: normalized, errorCode: null, error: null };
  }

  if (record.success === false && isKnownVerifyErrorCode(record.errorCode)) {
    return { delivery: null, errorCode: record.errorCode, error: null };
  }

  return {
    delivery: null,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_verify_proof_and_mark_delivered.',
  };
}

export type RemoveProofPhotoErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'INVALID_DELIVERY_STATUS'
  | 'PROOF_NOT_FOUND';

const KNOWN_REMOVE_ERROR_CODES: RemoveProofPhotoErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'INVALID_DELIVERY_STATUS',
  'PROOF_NOT_FOUND',
];

function isKnownRemoveErrorCode(value: unknown): value is RemoveProofPhotoErrorCode {
  return typeof value === 'string' && (KNOWN_REMOVE_ERROR_CODES as string[]).includes(value);
}

export interface RemoveProofPhotoResult {
  success: boolean;
  errorCode: RemoveProofPhotoErrorCode | null;
  error: string | null;
}

// Removes a photo the courier has already finalized-uploaded, but only
// before the delivery is verified/marked delivered — see the SQL comment on
// courier_remove_proof_photo() in supabase/schema.sql. Once a delivery is
// delivered, no delete path exists for any role.
export async function removeProofPhoto(deliveryId: string, proofId: string): Promise<RemoveProofPhotoResult> {
  const { data, error } = await supabase.rpc('courier_remove_proof_photo', {
    p_delivery_id: deliveryId,
    p_proof_id: proofId,
  });

  if (error) {
    return { success: false, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      success: false,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_remove_proof_photo.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    return { success: true, errorCode: null, error: null };
  }

  if (record.success === false && isKnownRemoveErrorCode(record.errorCode)) {
    return { success: false, errorCode: record.errorCode, error: null };
  }

  return {
    success: false,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_remove_proof_photo.',
  };
}

// ---------------------------------------------------------------------------
// Phase 8: Exception reporting
// ---------------------------------------------------------------------------

export type ExceptionPhotoUploadErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'INVALID_FILE_TYPE'
  | 'FILE_TOO_LARGE';

const KNOWN_EXCEPTION_PHOTO_UPLOAD_ERROR_CODES: ExceptionPhotoUploadErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'INVALID_FILE_TYPE',
  'FILE_TOO_LARGE',
];

function isKnownExceptionPhotoUploadErrorCode(value: unknown): value is ExceptionPhotoUploadErrorCode {
  return typeof value === 'string' && (KNOWN_EXCEPTION_PHOTO_UPLOAD_ERROR_CODES as string[]).includes(value);
}

export interface CreateExceptionPhotoUploadResult {
  storagePath: string | null;
  errorCode: ExceptionPhotoUploadErrorCode | null;
  error: string | null;
}

// Authorizes a storage path in the delivery-exception-photos bucket before
// the client uploads to it. Unlike createProofUpload(), this is valid at
// ANY active delivery stage, not only en_route_to_dropoff — see
// courier_create_exception_photo_upload() in supabase/schema.sql.
export async function createExceptionPhotoUpload(
  deliveryId: string,
  mimeType: string,
  fileSizeBytes: number
): Promise<CreateExceptionPhotoUploadResult> {
  const { data, error } = await supabase.rpc('courier_create_exception_photo_upload', {
    p_delivery_id: deliveryId,
    p_mime_type: mimeType,
    p_file_size_bytes: fileSizeBytes,
  });

  if (error) {
    return { storagePath: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      storagePath: null,
      errorCode: null,
      error: 'Received an unexpected response shape from courier_create_exception_photo_upload.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.storagePath === 'string') {
    return { storagePath: record.storagePath, errorCode: null, error: null };
  }

  if (record.success === false && isKnownExceptionPhotoUploadErrorCode(record.errorCode)) {
    return { storagePath: null, errorCode: record.errorCode, error: null };
  }

  return {
    storagePath: null,
    errorCode: null,
    error: 'Received an unexpected response shape from courier_create_exception_photo_upload.',
  };
}

export type ReportExceptionErrorCode =
  | 'NOT_A_COURIER'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'ALREADY_EXCEPTION'
  | 'NOTES_REQUIRED'
  | 'NOTES_TOO_SHORT'
  | 'PROOF_PATH_MISMATCH'
  | 'UPLOAD_NOT_FOUND';

const KNOWN_REPORT_EXCEPTION_ERROR_CODES: ReportExceptionErrorCode[] = [
  'NOT_A_COURIER',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'ALREADY_EXCEPTION',
  'NOTES_REQUIRED',
  'NOTES_TOO_SHORT',
  'PROOF_PATH_MISMATCH',
  'UPLOAD_NOT_FOUND',
];

function isKnownReportExceptionErrorCode(value: unknown): value is ReportExceptionErrorCode {
  return typeof value === 'string' && (KNOWN_REPORT_EXCEPTION_ERROR_CODES as string[]).includes(value);
}

export interface ReportExceptionResult {
  exceptionId: string | null;
  errorCode: ReportExceptionErrorCode | null;
  error: string | null;
}

// Calls courier_report_exception() — the sole path for a courier to flag a
// delivery as blocked. Sets the delivery's status to 'exception' server-side
// (couriers have no direct UPDATE grant on deliveries) and snapshots the
// delivery's prior status so admin_resolve_exception() can resume it
// correctly later. `photo` is optional — mirrors the brief's "optional
// photo" requirement; when provided, its storage path must already have
// been authorized by createExceptionPhotoUpload() and actually uploaded.
export async function reportException(
  deliveryId: string,
  exceptionType: ExceptionType,
  notes: string,
  photo?: { storagePath: string; mimeType: string; fileSizeBytes: number }
): Promise<ReportExceptionResult> {
  const { data, error } = await supabase.rpc('courier_report_exception', {
    p_delivery_id: deliveryId,
    p_exception_type: exceptionType,
    p_notes: notes,
    p_photo_storage_path: photo?.storagePath ?? null,
    p_photo_mime_type: photo?.mimeType ?? null,
    p_photo_file_size_bytes: photo?.fileSizeBytes ?? null,
  });

  if (error) {
    return { exceptionId: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { exceptionId: null, errorCode: null, error: 'Received an unexpected response shape from courier_report_exception.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.exceptionId === 'string') {
    return { exceptionId: record.exceptionId, errorCode: null, error: null };
  }

  if (record.success === false && isKnownReportExceptionErrorCode(record.errorCode)) {
    return { exceptionId: null, errorCode: record.errorCode, error: null };
  }

  return { exceptionId: null, errorCode: null, error: 'Received an unexpected response shape from courier_report_exception.' };
}

// ---------------------------------------------------------------------------
// Phase 8: Courier availability
// ---------------------------------------------------------------------------

export type SetAvailabilityErrorCode = 'NOT_A_COURIER' | 'INVALID_STATUS' | 'ALREADY_BUSY' | 'ACCOUNT_INACTIVE';

const KNOWN_SET_AVAILABILITY_ERROR_CODES: SetAvailabilityErrorCode[] = [
  'NOT_A_COURIER',
  'INVALID_STATUS',
  'ALREADY_BUSY',
  'ACCOUNT_INACTIVE',
];

function isKnownSetAvailabilityErrorCode(value: unknown): value is SetAvailabilityErrorCode {
  return typeof value === 'string' && (KNOWN_SET_AVAILABILITY_ERROR_CODES as string[]).includes(value);
}

export interface SetAvailabilityResult {
  status: CourierAvailabilityStatus | null;
  errorCode: SetAvailabilityErrorCode | null;
  error: string | null;
}

// Calls courier_set_availability() — self-service, restricted server-side
// to 'available'/'break' only ("Back Available" / "Break" per the brief).
// 'busy' is computed automatically from active deliveries
// (recompute_courier_availability(), see supabase/schema.sql) and 'offline'
// is an admin-only dispatch concept this phase (admin_set_courier_availability,
// in adminQueries.ts) — neither is reachable through this function.
export async function courierSetAvailability(status: 'available' | 'break'): Promise<SetAvailabilityResult> {
  const { data, error } = await supabase.rpc('courier_set_availability', { p_status: status });

  if (error) {
    return { status: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { status: null, errorCode: null, error: 'Received an unexpected response shape from courier_set_availability.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.status === 'string') {
    return { status: record.status as CourierAvailabilityStatus, errorCode: null, error: null };
  }

  if (record.success === false && isKnownSetAvailabilityErrorCode(record.errorCode)) {
    return { status: null, errorCode: record.errorCode, error: null };
  }

  return { status: null, errorCode: null, error: 'Received an unexpected response shape from courier_set_availability.' };
}

// Direct PostgREST read — "couriers_select" RLS already permits a courier
// to read their own row. Used to seed the availability toggle's initial
// state on the Profile screen. Also reads `active` (administratively
// active, Phase 4 — distinct from `availability_status`) so the UI can
// disable "Set Available" and explain why for an account that hasn't been
// activated by an admin yet — see courier_set_availability's ACCOUNT_INACTIVE
// rejection, which is the server-authoritative version of this same rule.
export async function fetchOwnAvailability(): Promise<{
  status: CourierAvailabilityStatus | null;
  active: boolean | null;
  error: string | null;
}> {
  const { data: userData } = await supabase.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) {
    return { status: null, active: null, error: 'Not signed in.' };
  }

  const { data, error } = await supabase
    .from('couriers')
    .select('availability_status, active')
    .eq('profile_id', userId)
    .single();

  if (error) {
    return { status: null, active: null, error: error.message };
  }

  return {
    status: (data?.availability_status as CourierAvailabilityStatus | undefined) ?? null,
    active: typeof data?.active === 'boolean' ? data.active : null,
    error: null,
  };
}
