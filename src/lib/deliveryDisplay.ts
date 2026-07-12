import { PillTone } from '@/components';
import { DeliveryItemType, DeliveryStatus, DeliveryUrgency } from '@/types/db';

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
  courier_accepted: 'Courier accepted job',
  en_route_to_pickup: 'Courier en route to pickup',
  picked_up: 'Package picked up',
  en_route_to_dropoff: 'En route to drop-off',
  delivered: 'Delivered',
  exception_reported: 'Exception reported',
  cancelled: 'Delivery cancelled',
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

// The only forward path this schema's delivery_status enum supports for a
// courier — there is no distinct "accepted" state separate from "assigned"
// (see the SQL comment on courier_update_delivery_status() in
// supabase/schema.sql). Statuses with no entry here (requested, delivered,
// exception, cancelled) have no courier-initiated next action.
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
  en_route_to_dropoff: {
    nextStatus: 'delivered',
    buttonLabel: 'Mark Delivered',
    confirmTitle: 'Confirm delivery',
    confirmMessage: 'Confirm that this delivery has been successfully delivered.',
  },
};

export function formatDeliveryEventLabel(eventType: string): string {
  if (deliveryEventLabel[eventType]) return deliveryEventLabel[eventType];
  return eventType
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
