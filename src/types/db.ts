// Mirrors supabase/schema.sql. Field names match the Postgres columns
// exactly (snake_case) so rows returned by supabase-js need no mapping.

export type ProfileRole = 'facility_user' | 'courier' | 'admin';

export type DeliveryStatus =
  | 'requested'
  | 'assigned'
  | 'en_route_to_pickup'
  | 'picked_up'
  | 'en_route_to_dropoff'
  | 'delivered'
  | 'exception'
  | 'cancelled';

export type DeliveryUrgency = 'standard' | 'priority' | 'stat';

export type DeliveryItemType =
  | 'lab_specimen'
  | 'prescription'
  | 'medical_supply'
  | 'documents'
  | 'other';

export type ProofFileType = 'photo' | 'signature' | 'document' | 'scan';

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'void';

// Phase 8.
export type ExceptionType =
  | 'recipient_unavailable'
  | 'incorrect_address'
  | 'facility_closed'
  | 'access_denied'
  | 'vehicle_issue'
  | 'package_damaged'
  | 'weather_delay'
  | 'traffic_delay'
  | 'customer_refusal'
  | 'other';

// Phase 8. Separate from Courier.active (account-enabled, Phase 4) — this is
// dispatch-facing status. 'busy' is computed server-side, never set directly.
export type CourierAvailabilityStatus = 'available' | 'busy' | 'offline' | 'break';

export type SlaStatus = 'green' | 'yellow' | 'red';

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: ProfileRole;
  facility_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Facility {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  billing_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface Courier {
  id: string;
  profile_id: string;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_plate: string | null;
  active: boolean;
  current_lat: number | null;
  current_lng: number | null;
  last_location_at: string | null;
  // Phase 8. Dispatch-facing status, independent of `active`.
  availability_status: CourierAvailabilityStatus;
  created_at: string;
  updated_at: string;
}

export interface Delivery {
  id: string;
  facility_id: string;
  requested_by: string;
  assigned_courier_id: string | null;

  pickup_name: string;
  pickup_address: string;
  pickup_city: string;
  pickup_state: string;
  pickup_zip: string;
  pickup_contact_name: string;
  pickup_contact_phone: string;

  dropoff_name: string;
  dropoff_address: string;
  dropoff_city: string;
  dropoff_state: string;
  dropoff_zip: string;
  dropoff_contact_name: string;
  dropoff_contact_phone: string;

  item_type: DeliveryItemType;
  item_description: string | null;
  urgency: DeliveryUrgency;
  status: DeliveryStatus;
  chain_of_custody_required: boolean;
  special_instructions: string | null;

  requested_pickup_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;

  // Proof-of-delivery verification (Phase 6).
  courier_confirmed: boolean;
  recipient_name: string | null;
  delivery_notes: string | null;
  proof_verified_at: string | null;
  proof_verified_by: string | null;

  // Cancellation (Phase 8).
  cancellation_reason: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;

  created_at: string;
  updated_at: string;
}

export interface DeliveryEvent {
  id: string;
  delivery_id: string;
  actor_profile_id: string | null;
  event_type: string;
  status: DeliveryStatus | null;
  notes: string | null;
  latitude: number | null;
  longitude: number | null;
  created_at: string;
}

export type ProofFileOrientation = 'portrait' | 'landscape' | 'square';

export interface ProofFile {
  id: string;
  delivery_id: string;
  uploaded_by: string;
  file_type: ProofFileType;
  storage_path: string;
  mime_type: string | null;
  file_size_bytes: number | null;
  // Photo/signature metadata (Phase 6.1). width/height/image_hash are
  // client-supplied and bounds-validated, not independently re-derived
  // server-side. orientation is derived server-side from width/height.
  width: number | null;
  height: number | null;
  orientation: ProofFileOrientation | null;
  image_hash: string | null;
  // Retention (Phase 6.1) — never set by application code yet. See
  // docs/SECURITY_GUIDE.md.
  archived: boolean;
  archived_at: string | null;
  captured_at: string;
  created_at: string;
}

export interface ExceptionRecord {
  id: string;
  delivery_id: string;
  reported_by: string;
  type: string;
  description: string;
  resolved: boolean;
  resolved_at: string | null;
  // Phase 8.
  exception_type: ExceptionType;
  photo_storage_path: string | null;
  delivery_status_at_time: DeliveryStatus | null;
  // GPS placeholder — reserved for a future location phase, never populated
  // by any current UI.
  latitude: number | null;
  longitude: number | null;
  created_at: string;
}

// Phase 8. General-purpose admin audit trail — distinct from DeliveryEvent
// (delivery-specific chain-of-custody, visible to any party on the delivery).
export interface AuditLogEntry {
  id: string;
  occurred_at: string;
  actor_profile_id: string | null;
  actor_role: ProfileRole | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
}

// Phase 8.
export interface SlaRule {
  id: string;
  urgency: DeliveryUrgency;
  assignment_minutes: number;
  pickup_minutes: number;
  transit_minutes: number;
  delivery_minutes: number;
  created_at: string;
  updated_at: string;
}

export interface Invoice {
  id: string;
  facility_id: string;
  invoice_number: string;
  status: InvoiceStatus;
  amount_cents: number;
  period_start: string;
  period_end: string;
  due_date: string;
  created_at: string;
  updated_at: string;
}

// Customer tracking (Phase 7). The raw token is never persisted — only its
// SHA-256 hash — so this row shape never includes it. See
// docs/SECURITY_GUIDE.md.
export interface DeliveryTrackingLink {
  id: string;
  delivery_id: string;
  token_hash: string;
  revoked: boolean;
  revoked_at: string | null;
  revoked_by: string | null;
  expires_at: string;
  created_by: string | null;
  created_at: string;
  last_accessed_at: string | null;
  access_count: number;
}
