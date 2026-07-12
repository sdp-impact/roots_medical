import { ACTIVE_DELIVERY_STATUSES } from './deliveryDisplay';
import { supabase } from './supabase';
import { Delivery, DeliveryEvent, DeliveryStatus } from '@/types/db';

const IN_PROGRESS_STATUSES: DeliveryStatus[] = [
  'assigned',
  'en_route_to_pickup',
  'picked_up',
  'en_route_to_dropoff',
];

export interface DeliveryWithRelations extends Delivery {
  facilities: { name: string; contact_name?: string | null; contact_phone?: string | null } | null;
  couriers: { id: string; profiles: { full_name: string | null } | null } | null;
}

export interface AdminDashboardStats {
  activeCount: number;
  requestedCount: number;
  inProgressCount: number;
  deliveredTodayCount: number;
  exceptionCount: number;
  activeCourierCount: number;
}

export interface RecentActivityEvent extends DeliveryEvent {
  deliveries: { id: string; pickup_name: string; dropoff_name: string } | null;
}

export interface AdminDashboardData {
  stats: AdminDashboardStats;
  recentActivity: RecentActivityEvent[];
  error: string | null;
}

export async function fetchAdminDashboardData(): Promise<AdminDashboardData> {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [
    activeResult,
    requestedResult,
    inProgressResult,
    deliveredTodayResult,
    exceptionResult,
    courierResult,
    activityResult,
  ] = await Promise.all([
    supabase
      .from('deliveries')
      .select('id', { count: 'exact', head: true })
      .in('status', ACTIVE_DELIVERY_STATUSES),
    supabase.from('deliveries').select('id', { count: 'exact', head: true }).eq('status', 'requested'),
    supabase.from('deliveries').select('id', { count: 'exact', head: true }).in('status', IN_PROGRESS_STATUSES),
    supabase
      .from('deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'delivered')
      .gte('delivered_at', todayStart.toISOString()),
    supabase.from('deliveries').select('id', { count: 'exact', head: true }).eq('status', 'exception'),
    supabase.from('couriers').select('id', { count: 'exact', head: true }).eq('active', true),
    supabase
      .from('delivery_events')
      .select('*, deliveries(id, pickup_name, dropoff_name)')
      .order('created_at', { ascending: false })
      .limit(8),
  ]);

  const error =
    activeResult.error?.message ??
    requestedResult.error?.message ??
    inProgressResult.error?.message ??
    deliveredTodayResult.error?.message ??
    exceptionResult.error?.message ??
    courierResult.error?.message ??
    activityResult.error?.message ??
    null;

  return {
    stats: {
      activeCount: activeResult.count ?? 0,
      requestedCount: requestedResult.count ?? 0,
      inProgressCount: inProgressResult.count ?? 0,
      deliveredTodayCount: deliveredTodayResult.count ?? 0,
      exceptionCount: exceptionResult.count ?? 0,
      activeCourierCount: courierResult.count ?? 0,
    },
    recentActivity: (activityResult.data as RecentActivityEvent[] | null) ?? [],
    error,
  };
}

export async function fetchAdminDeliveries(
  statusFilter?: DeliveryStatus | DeliveryStatus[]
): Promise<{ deliveries: DeliveryWithRelations[]; error: string | null }> {
  let query = supabase
    .from('deliveries')
    .select('*, facilities(name), couriers(id, profiles(full_name))')
    .order('created_at', { ascending: false });

  if (statusFilter) {
    query = Array.isArray(statusFilter) ? query.in('status', statusFilter) : query.eq('status', statusFilter);
  }

  const { data, error } = await query;
  return { deliveries: (data as DeliveryWithRelations[] | null) ?? [], error: error?.message ?? null };
}

export async function fetchAdminDeliveryDetail(deliveryId: string): Promise<{
  delivery: DeliveryWithRelations | null;
  events: DeliveryEvent[];
  error: string | null;
}> {
  const [deliveryResult, eventsResult] = await Promise.all([
    supabase
      .from('deliveries')
      .select('*, facilities(name, contact_name, contact_phone), couriers(id, profiles(full_name))')
      .eq('id', deliveryId)
      .single(),
    supabase
      .from('delivery_events')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('created_at', { ascending: true }),
  ]);

  return {
    delivery: (deliveryResult.data as DeliveryWithRelations | null) ?? null,
    events: eventsResult.data ?? [],
    error: deliveryResult.error?.message ?? eventsResult.error?.message ?? null,
  };
}

export interface AssignableCourier {
  id: string;
  active: boolean;
  vehicle_make: string | null;
  vehicle_model: string | null;
  profiles: { full_name: string | null } | null;
}

export async function fetchActiveCouriers(): Promise<{ couriers: AssignableCourier[]; error: string | null }> {
  const { data, error } = await supabase
    .from('couriers')
    .select('id, active, vehicle_make, vehicle_model, profiles(full_name)')
    .eq('active', true)
    .order('created_at', { ascending: true });

  return { couriers: (data as AssignableCourier[] | null) ?? [], error: error?.message ?? null };
}

export type AdminAssignErrorCode =
  | 'NOT_AUTHORIZED'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_LOCKED'
  | 'COURIER_NOT_FOUND';

const KNOWN_ASSIGN_ERROR_CODES: AdminAssignErrorCode[] = [
  'NOT_AUTHORIZED',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
  'COURIER_NOT_FOUND',
];

function isKnownAssignErrorCode(value: unknown): value is AdminAssignErrorCode {
  return typeof value === 'string' && (KNOWN_ASSIGN_ERROR_CODES as string[]).includes(value);
}

export interface AdminAssignResult {
  delivery: Delivery | null;
  errorCode: AdminAssignErrorCode | null;
  // Only set for unexpected failures (network, unknown response shape) —
  // never used to represent an expected rejection.
  error: string | null;
}

// Calls admin_assign_courier_to_delivery() — a single atomic RPC that
// updates the delivery and inserts the corresponding delivery_events row in
// one transaction, replacing the previous two-call approach where a failure
// between the update and the insert could leave an assignment with no
// audit trail. Expected rejections come back as a structured errorCode,
// never a raised exception the caller has to parse.
export async function assignCourierToDelivery(
  deliveryId: string,
  courierId: string
): Promise<AdminAssignResult> {
  const { data, error } = await supabase.rpc('admin_assign_courier_to_delivery', {
    p_delivery_id: deliveryId,
    p_courier_id: courierId,
  });

  if (error) {
    return { delivery: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      delivery: null,
      errorCode: null,
      error: 'Received an unexpected response shape from admin_assign_courier_to_delivery.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    return { delivery: (record.delivery as Delivery) ?? null, errorCode: null, error: null };
  }

  if (record.success === false && isKnownAssignErrorCode(record.errorCode)) {
    return { delivery: null, errorCode: record.errorCode, error: null };
  }

  return {
    delivery: null,
    errorCode: null,
    error: 'Received an unexpected response shape from admin_assign_courier_to_delivery.',
  };
}

export interface CourierWithProfile {
  id: string;
  active: boolean;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_plate: string | null;
  last_location_at: string | null;
  profiles: { full_name: string | null; email: string; phone: string | null } | null;
}

export async function fetchAdminCouriers(): Promise<{
  couriers: CourierWithProfile[];
  activeDeliveryCounts: Record<string, number>;
  error: string | null;
}> {
  const [courierResult, deliveryResult] = await Promise.all([
    supabase
      .from('couriers')
      .select(
        'id, active, vehicle_make, vehicle_model, vehicle_plate, last_location_at, profiles(full_name, email, phone)'
      )
      .order('created_at', { ascending: true }),
    supabase
      .from('deliveries')
      .select('assigned_courier_id')
      .in('status', ACTIVE_DELIVERY_STATUSES)
      .not('assigned_courier_id', 'is', null),
  ]);

  const activeDeliveryCounts: Record<string, number> = {};
  (deliveryResult.data ?? []).forEach((row: { assigned_courier_id: string | null }) => {
    if (!row.assigned_courier_id) return;
    activeDeliveryCounts[row.assigned_courier_id] = (activeDeliveryCounts[row.assigned_courier_id] ?? 0) + 1;
  });

  return {
    couriers: (courierResult.data as CourierWithProfile[] | null) ?? [],
    activeDeliveryCounts,
    error: courierResult.error?.message ?? deliveryResult.error?.message ?? null,
  };
}
