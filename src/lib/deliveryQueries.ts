import { ACTIVE_DELIVERY_STATUSES } from './deliveryDisplay';
import { supabase } from './supabase';
import { Delivery } from '@/types/db';

export interface FacilityDashboardStats {
  activeCount: number;
  deliveredThisMonthCount: number;
  exceptionCount: number;
}

export interface FacilityDashboardData {
  stats: FacilityDashboardStats;
  recentDeliveries: Delivery[];
  error: string | null;
}

export async function fetchFacilityDashboardData(facilityId: string): Promise<FacilityDashboardData> {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [activeResult, deliveredResult, exceptionResult, recentResult] = await Promise.all([
    supabase
      .from('deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('facility_id', facilityId)
      .in('status', ACTIVE_DELIVERY_STATUSES),
    supabase
      .from('deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('facility_id', facilityId)
      .eq('status', 'delivered')
      .gte('delivered_at', monthStart.toISOString()),
    supabase
      .from('deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('facility_id', facilityId)
      .eq('status', 'exception'),
    supabase
      .from('deliveries')
      .select('*')
      .eq('facility_id', facilityId)
      .order('created_at', { ascending: false })
      .limit(5),
  ]);

  const error =
    activeResult.error?.message ??
    deliveredResult.error?.message ??
    exceptionResult.error?.message ??
    recentResult.error?.message ??
    null;

  return {
    stats: {
      activeCount: activeResult.count ?? 0,
      deliveredThisMonthCount: deliveredResult.count ?? 0,
      exceptionCount: exceptionResult.count ?? 0,
    },
    recentDeliveries: recentResult.data ?? [],
    error,
  };
}
