import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';

import { AppCard, AppScreen, AppText, Banner, BannerData, DeliverySummaryRow, ScreenHeader } from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import { DeliveryWithRelations, fetchAdminDeliveries } from '@/lib/adminQueries';
import { deliveryStatusLabel } from '@/lib/deliveryDisplay';
import { subscribeToAdminDeliveries } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';
import { DeliveryStatus } from '@/types/db';

type FilterValue = 'all' | 'requested' | 'assigned' | 'in_progress' | 'delivered' | 'exception';

const IN_PROGRESS_STATUSES: DeliveryStatus[] = ['en_route_to_pickup', 'picked_up', 'en_route_to_dropoff'];

const filters: { value: FilterValue; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'requested', label: 'Requested' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'exception', label: 'Exception' },
];

function statusArgFor(filter: FilterValue): DeliveryStatus | DeliveryStatus[] | undefined {
  if (filter === 'all') return undefined;
  if (filter === 'in_progress') return IN_PROGRESS_STATUSES;
  return filter;
}

// Diffs two successive fetches of the (filter-scoped) admin list into
// courier-progress notifications — status changes on deliveries already
// known to this screen, which is what a dispatcher cares about ("courier
// accepted / picked up / delivered"), not every raw row change.
function detectStatusChangeEvents(
  prev: DeliveryWithRelations[],
  next: DeliveryWithRelations[]
): BannerData[] {
  const prevById = new Map(prev.map((d) => [d.id, d]));
  const events: BannerData[] = [];

  for (const delivery of next) {
    const previous = prevById.get(delivery.id);
    if (previous && previous.status !== delivery.status) {
      events.push({
        id: `status:${delivery.id}:${delivery.status}`,
        title: `${delivery.pickup_name} → ${delivery.dropoff_name}`,
        message: `Now ${deliveryStatusLabel[delivery.status]}`,
        tone: delivery.status === 'exception' ? 'warning' : 'info',
      });
    }
  }

  return events;
}

export default function AdminDeliveriesScreen() {
  const [filter, setFilter] = useState<FilterValue>('all');
  const [deliveries, setDeliveries] = useState<DeliveryWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<BannerData | null>(null);

  const { showConnectionWarning, handleConnectionStateChange } = useConnectionWarning();

  const isFetchingRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasLoadedOnceRef = useRef(false);
  const previousDeliveriesRef = useRef<DeliveryWithRelations[]>([]);
  const shownEventKeysRef = useRef(new Set<string>());
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (activeFilter: FilterValue) => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const result = await fetchAdminDeliveries(statusArgFor(activeFilter));

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setLoading(false);
    setRefreshing(false);

    if (result.error) {
      setError(result.error);
      hasLoadedOnceRef.current = true;
      return;
    }

    if (hasLoadedOnceRef.current) {
      const events = detectStatusChangeEvents(previousDeliveriesRef.current, result.deliveries).filter(
        (event) => !shownEventKeysRef.current.has(event.id)
      );
      events.forEach((event) => shownEventKeysRef.current.add(event.id));
      if (events.length > 0) setNotification(events[0]);
    }

    previousDeliveriesRef.current = result.deliveries;
    hasLoadedOnceRef.current = true;
    setDeliveries(result.deliveries);
  }, []);

  useEffect(() => {
    hasLoadedOnceRef.current = false;
    load(filter);
  }, [filter, load]);

  // Live: reruns the current filter's query on any delivery/delivery_events
  // change. Admin RLS is unconditional, so unlike the courier screens this
  // never needs a periodic reconciliation fallback — every change that
  // matters to an admin produces a deliverable event.
  useEffect(() => {
    const unsubscribe = subscribeToAdminDeliveries(() => load(filterRef.current), {
      onConnectionStateChange: handleConnectionStateChange,
    });
    return unsubscribe;
  }, [load, handleConnectionStateChange]);

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Admin / Dispatch"
        title="All Deliveries"
        subtitle={`${deliveries.length} record${deliveries.length === 1 ? '' : 's'}`}
        showBack
      />

      <Banner
        banner={
          showConnectionWarning
            ? {
                id: 'connection-warning',
                title: 'Live updates are temporarily unavailable.',
                message: 'Pull to refresh.',
                tone: 'warning',
              }
            : null
        }
        onDismiss={() => {}}
        autoDismissMs={null}
      />
      <Banner banner={notification} onDismiss={() => setNotification(null)} />

      <View style={styles.filterRow}>
        {filters.map((f) => (
          <Pressable
            key={f.value}
            onPress={() => setFilter(f.value)}
            style={[styles.filterChip, filter === f.value && styles.filterChipSelected]}
          >
            <AppText
              style={[styles.filterLabel, filter === f.value && styles.filterLabelSelected]}
            >
              {f.label}
            </AppText>
          </Pressable>
        ))}
      </View>

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load(filter)} tintColor={colors.maroon} />
          }
        >
          {deliveries.length === 0 ? (
            <AppCard variant="outline">
              <AppText variant="subtitle">No deliveries found</AppText>
              <AppText variant="bodyMuted">Try a different filter.</AppText>
            </AppCard>
          ) : (
            <View style={styles.list}>
              {deliveries.map((delivery) => (
                <DeliverySummaryRow
                  key={delivery.id}
                  delivery={delivery}
                  facilityName={delivery.facilities?.name}
                  courierName={delivery.couriers?.profiles?.full_name ?? undefined}
                  onPress={() => router.push(`/admin/delivery/${delivery.id}`)}
                />
              ))}
            </View>
          )}
        </ScrollView>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.xl,
  },
  filterChip: {
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.panel,
  },
  filterChipSelected: {
    backgroundColor: colors.maroonSoft,
    borderColor: colors.maroon,
  },
  filterLabel: {
    fontSize: 12,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  filterLabelSelected: {
    color: colors.textPrimary,
  },
  loading: {
    marginTop: spacing['2xl'],
  },
  scrollContent: {
    paddingBottom: spacing['3xl'],
  },
  list: {
    gap: spacing.md,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
