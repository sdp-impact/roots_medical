import { ACTIVE_DELIVERY_STATUSES } from './deliveryDisplay';
import { supabase } from './supabase';
import {
  AuditLogEntry,
  CourierAvailabilityStatus,
  Delivery,
  DeliveryEvent,
  DeliveryStatus,
  DeliveryUrgency,
  ExceptionRecord,
  SlaStatus,
} from '@/types/db';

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
  exceptions: ExceptionRecord[];
  error: string | null;
}> {
  const [deliveryResult, eventsResult, exceptionsResult] = await Promise.all([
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
    supabase
      .from('exceptions')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('created_at', { ascending: false }),
  ]);

  return {
    delivery: (deliveryResult.data as DeliveryWithRelations | null) ?? null,
    events: eventsResult.data ?? [],
    exceptions: (exceptionsResult.data as ExceptionRecord[] | null) ?? [],
    error: deliveryResult.error?.message ?? eventsResult.error?.message ?? exceptionsResult.error?.message ?? null,
  };
}

export interface AssignableCourier {
  id: string;
  active: boolean;
  vehicle_make: string | null;
  vehicle_model: string | null;
  availability_status: CourierAvailabilityStatus;
  profiles: { full_name: string | null } | null;
}

export async function fetchActiveCouriers(): Promise<{ couriers: AssignableCourier[]; error: string | null }> {
  const { data, error } = await supabase
    .from('couriers')
    .select('id, active, vehicle_make, vehicle_model, availability_status, profiles(full_name)')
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
//
// Phase 8: also accepts an optional reason (surfaced when this is a
// reassignment — swapping the courier on a delivery that already has one —
// as well as a first-time assignment). The RPC records it on both
// delivery_events and audit_log and recomputes availability for the
// previous and new courier.
export async function assignCourierToDelivery(
  deliveryId: string,
  courierId: string,
  reason?: string
): Promise<AdminAssignResult> {
  const { data, error } = await supabase.rpc('admin_assign_courier_to_delivery', {
    p_delivery_id: deliveryId,
    p_courier_id: courierId,
    p_reason: reason ?? null,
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
  availability_status: CourierAvailabilityStatus;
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
        'id, active, vehicle_make, vehicle_model, vehicle_plate, last_location_at, availability_status, profiles(full_name, email, phone)'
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

// ---------------------------------------------------------------------------
// Phase 8: Cancellation
// ---------------------------------------------------------------------------

export type AdminCancelErrorCode = 'NOT_AUTHORIZED' | 'REASON_REQUIRED' | 'DELIVERY_NOT_FOUND' | 'DELIVERY_LOCKED';

const KNOWN_CANCEL_ERROR_CODES: AdminCancelErrorCode[] = [
  'NOT_AUTHORIZED',
  'REASON_REQUIRED',
  'DELIVERY_NOT_FOUND',
  'DELIVERY_LOCKED',
];

function isKnownCancelErrorCode(value: unknown): value is AdminCancelErrorCode {
  return typeof value === 'string' && (KNOWN_CANCEL_ERROR_CODES as string[]).includes(value);
}

export interface AdminCancelResult {
  delivery: Delivery | null;
  errorCode: AdminCancelErrorCode | null;
  error: string | null;
}

// Calls admin_cancel_delivery() — admin-only, blocked once a delivery is
// already 'delivered' or 'cancelled' (DELIVERY_LOCKED), and requires a
// non-empty reason (REASON_REQUIRED). Terminal: no RPC exists to move a
// delivery back out of 'cancelled'.
export async function cancelDelivery(deliveryId: string, reason: string): Promise<AdminCancelResult> {
  const { data, error } = await supabase.rpc('admin_cancel_delivery', {
    p_delivery_id: deliveryId,
    p_reason: reason,
  });

  if (error) {
    return { delivery: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { delivery: null, errorCode: null, error: 'Received an unexpected response shape from admin_cancel_delivery.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    return { delivery: (record.delivery as Delivery) ?? null, errorCode: null, error: null };
  }

  if (record.success === false && isKnownCancelErrorCode(record.errorCode)) {
    return { delivery: null, errorCode: record.errorCode, error: null };
  }

  return { delivery: null, errorCode: null, error: 'Received an unexpected response shape from admin_cancel_delivery.' };
}

// ---------------------------------------------------------------------------
// Phase 8: Exception resolution
// ---------------------------------------------------------------------------

export type AdminResolveExceptionErrorCode =
  | 'NOT_AUTHORIZED'
  | 'INVALID_RESUME_STATUS'
  | 'EXCEPTION_NOT_FOUND'
  | 'DELIVERY_NOT_IN_EXCEPTION';

const KNOWN_RESOLVE_ERROR_CODES: AdminResolveExceptionErrorCode[] = [
  'NOT_AUTHORIZED',
  'INVALID_RESUME_STATUS',
  'EXCEPTION_NOT_FOUND',
  'DELIVERY_NOT_IN_EXCEPTION',
];

function isKnownResolveErrorCode(value: unknown): value is AdminResolveExceptionErrorCode {
  return typeof value === 'string' && (KNOWN_RESOLVE_ERROR_CODES as string[]).includes(value);
}

export interface AdminResolveExceptionResult {
  success: boolean;
  errorCode: AdminResolveExceptionErrorCode | null;
  error: string | null;
}

// Calls admin_resolve_exception() — the only way (besides cancellation) a
// delivery leaves 'exception' status. p_resumeStatus must be one of the
// courier workflow's normal in-flight statuses; it can never be 'delivered'
// (still requires the full proof-of-delivery flow).
export async function resolveException(
  exceptionId: string,
  resumeStatus: DeliveryStatus
): Promise<AdminResolveExceptionResult> {
  const { data, error } = await supabase.rpc('admin_resolve_exception', {
    p_exception_id: exceptionId,
    p_resume_status: resumeStatus,
  });

  if (error) {
    return { success: false, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { success: false, errorCode: null, error: 'Received an unexpected response shape from admin_resolve_exception.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true) {
    return { success: true, errorCode: null, error: null };
  }

  if (record.success === false && isKnownResolveErrorCode(record.errorCode)) {
    return { success: false, errorCode: record.errorCode, error: null };
  }

  return { success: false, errorCode: null, error: 'Received an unexpected response shape from admin_resolve_exception.' };
}

// ---------------------------------------------------------------------------
// Phase 8: Courier availability override
// ---------------------------------------------------------------------------

export type AdminSetAvailabilityErrorCode = 'NOT_AUTHORIZED' | 'COURIER_NOT_FOUND';

const KNOWN_SET_AVAILABILITY_ERROR_CODES: AdminSetAvailabilityErrorCode[] = ['NOT_AUTHORIZED', 'COURIER_NOT_FOUND'];

function isKnownSetAvailabilityErrorCode(value: unknown): value is AdminSetAvailabilityErrorCode {
  return typeof value === 'string' && (KNOWN_SET_AVAILABILITY_ERROR_CODES as string[]).includes(value);
}

export interface AdminSetAvailabilityResult {
  status: CourierAvailabilityStatus | null;
  errorCode: AdminSetAvailabilityErrorCode | null;
  error: string | null;
}

// Calls admin_set_courier_availability() — a dispatch override that can set
// any of the four availability states on any courier, unlike the courier's
// own self-service RPC (courierSetAvailability, in courierQueries.ts), which
// is restricted to 'available'/'break'.
export async function adminSetCourierAvailability(
  courierId: string,
  status: CourierAvailabilityStatus
): Promise<AdminSetAvailabilityResult> {
  const { data, error } = await supabase.rpc('admin_set_courier_availability', {
    p_courier_id: courierId,
    p_status: status,
  });

  if (error) {
    return { status: null, errorCode: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return {
      status: null,
      errorCode: null,
      error: 'Received an unexpected response shape from admin_set_courier_availability.',
    };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && typeof record.status === 'string') {
    return { status: record.status as CourierAvailabilityStatus, errorCode: null, error: null };
  }

  if (record.success === false && isKnownSetAvailabilityErrorCode(record.errorCode)) {
    return { status: null, errorCode: record.errorCode, error: null };
  }

  return {
    status: null,
    errorCode: null,
    error: 'Received an unexpected response shape from admin_set_courier_availability.',
  };
}

// ---------------------------------------------------------------------------
// Phase 8: Operations KPIs (reporting service)
// ---------------------------------------------------------------------------

export interface OperationsKpis {
  since: string;
  until: string;
  totalDeliveries: number;
  completed: number;
  cancelled: number;
  exceptions: number;
  completedPercent: number;
  cancelledPercent: number;
  exceptionPercent: number;
  avgDeliveryMinutes: number;
  avgPickupDelayMinutes: number;
  onTimeCount: number;
  lateCount: number;
  onTimePercent: number;
  activeCourierCount: number;
  availableCourierCount: number;
  busyCourierCount: number;
  offlineCourierCount: number;
  breakCourierCount: number;
  courierUtilizationPercent: number;
  topFacilities: { facility: string; count: number }[];
  deliveriesPerCourier: { courier: string; count: number }[];
  exceptionsByType: { type: string; count: number }[];
  deliveriesByHour: { hour: number; count: number }[];
  completionTrend: { date: string; completed: number; cancelled: number }[];
}

export interface OperationsKpisResult {
  kpis: OperationsKpis | null;
  error: string | null;
}

// Calls admin_get_operations_kpis() — a single, centralized reporting RPC
// rather than scattering aggregate queries across dashboard/export/report
// screens. `since`/`until` default (server-side) to the trailing 30 days
// when omitted.
export async function fetchOperationsKpis(since?: Date, until?: Date): Promise<OperationsKpisResult> {
  const { data, error } = await supabase.rpc('admin_get_operations_kpis', {
    p_since: since ? since.toISOString() : undefined,
    p_until: until ? until.toISOString() : undefined,
  });

  if (error) {
    return { kpis: null, error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { kpis: null, error: 'Received an unexpected response shape from admin_get_operations_kpis.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && record.kpis && typeof record.kpis === 'object') {
    return { kpis: record.kpis as OperationsKpis, error: null };
  }

  if (record.success === false) {
    return { kpis: null, error: 'Not authorized to view operations KPIs.' };
  }

  return { kpis: null, error: 'Received an unexpected response shape from admin_get_operations_kpis.' };
}

// ---------------------------------------------------------------------------
// Phase 8: SLA monitoring
// ---------------------------------------------------------------------------

export interface SlaOverviewRow {
  deliveryId: string;
  status: DeliveryStatus;
  urgency: DeliveryUrgency;
  elapsedMinutes: number;
  thresholdMinutes: number;
  slaStatus: SlaStatus;
}

export interface SlaOverviewResult {
  deliveries: SlaOverviewRow[];
  error: string | null;
}

// Calls admin_get_sla_overview() — green/yellow/red status per active
// delivery, derived server-side from sla_rules for its urgency tier.
export async function fetchSlaOverview(): Promise<SlaOverviewResult> {
  const { data, error } = await supabase.rpc('admin_get_sla_overview');

  if (error) {
    return { deliveries: [], error: error.message };
  }

  if (!data || typeof data !== 'object') {
    return { deliveries: [], error: 'Received an unexpected response shape from admin_get_sla_overview.' };
  }

  const record = data as Record<string, unknown>;

  if (record.success === true && Array.isArray(record.deliveries)) {
    return { deliveries: record.deliveries as SlaOverviewRow[], error: null };
  }

  if (record.success === false) {
    return { deliveries: [], error: 'Not authorized to view the SLA overview.' };
  }

  return { deliveries: [], error: 'Received an unexpected response shape from admin_get_sla_overview.' };
}

// ---------------------------------------------------------------------------
// Phase 8: Audit log
// ---------------------------------------------------------------------------

export interface AuditLogFilters {
  actionContains?: string;
  entityType?: string;
  since?: Date;
  until?: Date;
  limit?: number;
}

export interface AuditLogResult {
  entries: AuditLogEntry[];
  error: string | null;
}

// Direct PostgREST read, not an RPC — "audit_log_select" RLS already
// restricts this to admins, and every write to this table already goes
// through write_audit_log() (SECURITY DEFINER), so a read-only admin SELECT
// needs no extra server-side logic. Read-only: there is deliberately no
// insert/update/delete path exposed to any client.
export async function fetchAuditLog(filters: AuditLogFilters = {}): Promise<AuditLogResult> {
  let query = supabase
    .from('audit_log')
    .select('*')
    .order('occurred_at', { ascending: false })
    .limit(filters.limit ?? 200);

  if (filters.actionContains) {
    query = query.ilike('action', `%${filters.actionContains}%`);
  }
  if (filters.entityType) {
    query = query.eq('entity_type', filters.entityType);
  }
  if (filters.since) {
    query = query.gte('occurred_at', filters.since.toISOString());
  }
  if (filters.until) {
    query = query.lte('occurred_at', filters.until.toISOString());
  }

  const { data, error } = await query;
  return { entries: (data as AuditLogEntry[] | null) ?? [], error: error?.message ?? null };
}
