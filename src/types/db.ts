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

export interface ProofFile {
  id: string;
  delivery_id: string;
  uploaded_by: string;
  file_type: ProofFileType;
  storage_path: string;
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
  created_at: string;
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
