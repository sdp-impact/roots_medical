import { PillTone } from '@/components';
import {
  CourierAvailabilityStatus,
  DeliveryItemType,
  DeliveryStatus,
  DeliveryUrgency,
  ExceptionType,
  SlaStatus,
} from '@/types/db';

export const deliveryStatusLabel: Record<DeliveryStatus, string> = {
  requested: 'Requested',
  assigned: 'Assigned',
  en_route_to_pickup: 'En Route to Pickup',
  picked_up: 'Picked Up',
  en_route_to_dropoff: 'En Route to Drop-off',
  delivered: 'Delivered',
  exception: 'Exception',
  cancelled: 'Cancelled',
};

export const deliveryStatusTone: Record<DeliveryStatus, PillTone> = {
  requested: 'info',
  assigned: 'info',
  en_route_to_pickup: 'warning',
  picked_up: 'warning',
  en_route_to_dropoff: 'warning',
  delivered: 'success',
  exception: 'danger',
  cancelled: 'muted',
};

export const deliveryUrgencyLabel: Record<DeliveryUrgency, string> = {
  standard: 'Standard',
  priority: 'Priority',
  stat: 'STAT',
};

export const deliveryUrgencyTone: Record<DeliveryUrgency, PillTone> = {
  standard: 'muted',
  priority: 'warning',
  stat: 'danger',
};

export const deliveryItemTypeLabel: Record<DeliveryItemType, string> = {
  lab_specimen: 'Lab Specimen',
  prescription: 'Prescription',
  medical_supply: 'Medical Supply',
  documents: 'Documents',
  other: 'Other',
};

export const deliveryEventLabel: Record<string, string> = {
  delivery_requested: 'Delivery requested',
  assigned: 'Courier assigned',
  courier_assigned: 'Courier assigned',
  courier_reassigned: 'Courier reassigned',
  courier_accepted: 'Courier accepted job',
  en_route_to_pickup: 'Courier en route to pickup',
  picked_up: 'Package picked up',
  en_route_to_dropoff: 'En route to drop-off',
  delivery_photo_uploaded: 'Delivery photo uploaded',
  delivery_photo_removed: 'Delivery photo removed',
  recipient_signature_captured: 'Recipient signature captured',
  proof_of_delivery_verified: 'Proof of delivery verified',
  delivered: 'Delivered',
  exception_reported: 'Exception reported',
  exception_resolved: 'Exception resolved',
  cancelled: 'Delivery cancelled',
};

// Phase 8.
export const exceptionTypeLabel: Record<ExceptionType, string> = {
  recipient_unavailable: 'Recipient Unavailable',
  incorrect_address: 'Incorrect Address',
  facility_closed: 'Facility Closed',
  access_denied: 'Access Denied',
  vehicle_issue: 'Vehicle Issue',
  package_damaged: 'Package Damaged',
  weather_delay: 'Weather Delay',
  traffic_delay: 'Traffic Delay',
  customer_refusal: 'Customer Refusal',
  other: 'Other',
};

// Phase 8. Dispatch-facing courier status — distinct from Courier.active
// (account-enabled). 'busy' is computed server-side, never set by a user
// directly.
export const courierAvailabilityLabel: Record<CourierAvailabilityStatus, string> = {
  available: 'Available',
  busy: 'Busy',
  offline: 'Offline',
  break: 'On Break',
};

export const courierAvailabilityTone: Record<CourierAvailabilityStatus, PillTone> = {
  available: 'success',
  busy: 'warning',
  offline: 'muted',
  break: 'info',
};

// Phase 8. Green/yellow/red SLA status, as computed by admin_get_sla_overview().
export const slaStatusLabel: Record<SlaStatus, string> = {
  green: 'On Track',
  yellow: 'Approaching SLA',
  red: 'SLA Exceeded',
};

export const slaStatusTone: Record<SlaStatus, PillTone> = {
  green: 'success',
  yellow: 'warning',
  red: 'danger',
};

// Statuses that represent a delivery still "in flight" (not delivered/cancelled).
export const ACTIVE_DELIVERY_STATUSES: DeliveryStatus[] = [
  'requested',
  'assigned',
  'en_route_to_pickup',
  'picked_up',
  'en_route_to_dropoff',
  'exception',
];

export interface CourierDeliveryAction {
  nextStatus: DeliveryStatus;
  buttonLabel: string;
  confirmTitle: string;
  confirmMessage: string;
}

// The forward path this schema's delivery_status enum supports for a
// courier via the simple confirm-and-transition flow — there is no
// distinct "accepted" state separate from "assigned" (see the SQL comment
// on courier_update_delivery_status() in supabase/schema.sql). Statuses
// with no entry here have no *simple* courier-initiated next action:
// 'requested'/'delivered'/'exception'/'cancelled' have none at all, and
// 'en_route_to_dropoff' deliberately has none here — that stage requires
// the full proof-of-delivery flow (see ProofChecklist / the delivery
// detail screen), not a one-tap confirm modal, so
// courier_update_delivery_status() no longer even accepts a transition out
// of it (see supabase/schema.sql — Phase 6).
export const courierNextAction: Partial<Record<DeliveryStatus, CourierDeliveryAction>> = {
  assigned: {
    nextStatus: 'en_route_to_pickup',
    buttonLabel: 'Accept & Start Pickup',
    confirmTitle: 'Accept delivery',
    confirmMessage: 'Confirm that you are heading to pick up this delivery.',
  },
  en_route_to_pickup: {
    nextStatus: 'picked_up',
    buttonLabel: 'Mark Picked Up',
    confirmTitle: 'Confirm pickup',
    confirmMessage: 'Confirm that you have collected this delivery.',
  },
  picked_up: {
    nextStatus: 'en_route_to_dropoff',
    buttonLabel: 'Start Delivery',
    confirmTitle: 'Start delivery',
    confirmMessage: 'Confirm that you are heading to the drop-off location.',
  },
};

export function formatDeliveryEventLabel(eventType: string): string {
  if (deliveryEventLabel[eventType]) return deliveryEventLabel[eventType];
  return eventType
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
