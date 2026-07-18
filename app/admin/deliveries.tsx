import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  AppButton,
  AppCard,
  AppScreen,
  AppText,
  Banner,
  BannerData,
  DeliverySummaryRow,
  Pill,
  ScreenHeader,
} from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import { DeliveryWithRelations, SlaOverviewRow, fetchAdminDeliveries, fetchSlaOverview } from '@/lib/adminQueries';
import { deliveryStatusLabel, deliveryUrgencyLabel, slaStatusLabel, slaStatusTone } from '@/lib/deliveryDisplay';
import { buildCsv, buildExportMetadataLines, buildHtmlTable, exportCsvFile, exportPdf } from '@/lib/exportUtils';
import { subscribeToAdminDeliveries } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';
import { DeliveryStatus } from '@/types/db';

type FilterValue = 'all' | 'requested' | 'assigned' | 'in_progress' | 'delivered' | 'exception';
type DateRangeMode = 'all' | 'today' | 'week' | 'month' | 'custom';
type SortMode = 'newest' | 'oldest' | 'priority' | 'scheduled' | 'completion';

const IN_PROGRESS_STATUSES: DeliveryStatus[] = ['en_route_to_pickup', 'picked_up', 'en_route_to_dropoff'];

const filters: { value: FilterValue; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'requested', label: 'Requested' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'exception', label: 'Exception' },
];

const dateRangeOptions: { value: DateRangeMode; label: string }[] = [
  { value: 'all', label: 'All Time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
  { value: 'custom', label: 'Custom' },
];

const sortOptions: { value: SortMode; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'priority', label: 'Priority' },
  { value: 'scheduled', label: 'Scheduled Time' },
  { value: 'completion', label: 'Completion Time' },
];

const URGENCY_RANK: Record<string, number> = { stat: 0, priority: 1, standard: 2 };

function statusArgFor(filter: FilterValue): DeliveryStatus | DeliveryStatus[] | undefined {
  if (filter === 'all') return undefined;
  if (filter === 'in_progress') return IN_PROGRESS_STATUSES;
  return filter;
}

function parseDateInput(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function matchesSearch(delivery: DeliveryWithRelations, query: string): boolean {
  if (!query.trim()) return true;
  const q = query.trim().toLowerCase();
  const haystack = [
    delivery.id,
    delivery.pickup_name,
    delivery.dropoff_name,
    delivery.facilities?.name,
    delivery.couriers?.profiles?.full_name,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

function matchesDateRange(
  delivery: DeliveryWithRelations,
  mode: DateRangeMode,
  customStart: string,
  customEnd: string
): boolean {
  if (mode === 'all') return true;
  const created = new Date(delivery.created_at);

  if (mode === 'today') {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return created >= start;
  }
  if (mode === 'week') {
    const start = new Date();
    start.setDate(start.getDate() - 7);
    return created >= start;
  }
  if (mode === 'month') {
    const start = new Date();
    start.setDate(start.getDate() - 30);
    return created >= start;
  }
  // custom
  const start = customStart ? parseDateInput(customStart) : null;
  const end = customEnd ? parseDateInput(customEnd) : null;
  if (start && created < start) return false;
  if (end && created > end) return false;
  return true;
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
  const { profile } = useAuth();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<FilterValue>('all');
  const [deliveries, setDeliveries] = useState<DeliveryWithRelations[]>([]);
  const [slaByDeliveryId, setSlaByDeliveryId] = useState<Record<string, SlaOverviewRow>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<BannerData | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [dateRangeMode, setDateRangeMode] = useState<DateRangeMode>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [sortBy, setSortBy] = useState<SortMode>('newest');
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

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

    const [result, slaResult] = await Promise.all([fetchAdminDeliveries(statusArgFor(activeFilter)), fetchSlaOverview()]);

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setLoading(false);
    setRefreshing(false);
    setSlaByDeliveryId(Object.fromEntries(slaResult.deliveries.map((row) => [row.deliveryId, row])));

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

  const visibleDeliveries = useMemo(() => {
    const filtered = deliveries.filter(
      (d) => matchesSearch(d, searchQuery) && matchesDateRange(d, dateRangeMode, customStart, customEnd)
    );

    const sorted = [...filtered];
    switch (sortBy) {
      case 'oldest':
        sorted.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
        break;
      case 'priority':
        sorted.sort((a, b) => {
          const rankDiff = (URGENCY_RANK[a.urgency] ?? 99) - (URGENCY_RANK[b.urgency] ?? 99);
          if (rankDiff !== 0) return rankDiff;
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        });
        break;
      case 'scheduled':
        sorted.sort((a, b) => {
          const aTime = a.requested_pickup_at ? new Date(a.requested_pickup_at).getTime() : Infinity;
          const bTime = b.requested_pickup_at ? new Date(b.requested_pickup_at).getTime() : Infinity;
          return aTime - bTime;
        });
        break;
      case 'completion':
        sorted.sort((a, b) => {
          const aTime = a.delivered_at ? new Date(a.delivered_at).getTime() : -Infinity;
          const bTime = b.delivered_at ? new Date(b.delivered_at).getTime() : -Infinity;
          return bTime - aTime;
        });
        break;
      default:
        sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return sorted;
  }, [deliveries, searchQuery, dateRangeMode, customStart, customEnd, sortBy]);

  const appliedFiltersDescription = useMemo(() => {
    const parts: string[] = [];
    const statusLabel = filters.find((f) => f.value === filter)?.label;
    if (statusLabel && filter !== 'all') parts.push(`Status: ${statusLabel}`);
    if (searchQuery.trim()) parts.push(`Search: "${searchQuery.trim()}"`);
    const rangeLabel = dateRangeOptions.find((r) => r.value === dateRangeMode)?.label;
    if (rangeLabel && dateRangeMode !== 'all') {
      parts.push(dateRangeMode === 'custom' ? `Date: ${customStart || '…'} to ${customEnd || '…'}` : `Date: ${rangeLabel}`);
    }
    const sortLabel = sortOptions.find((s) => s.value === sortBy)?.label;
    if (sortLabel) parts.push(`Sort: ${sortLabel}`);
    return parts.join(' · ');
  }, [filter, searchQuery, dateRangeMode, customStart, customEnd, sortBy]);

  const exportColumns = [
    { label: 'Reference', value: (d: DeliveryWithRelations) => d.id.slice(0, 8) },
    { label: 'Status', value: (d: DeliveryWithRelations) => deliveryStatusLabel[d.status] },
    { label: 'Urgency', value: (d: DeliveryWithRelations) => deliveryUrgencyLabel[d.urgency] },
    { label: 'Facility', value: (d: DeliveryWithRelations) => d.facilities?.name ?? '' },
    { label: 'Courier', value: (d: DeliveryWithRelations) => d.couriers?.profiles?.full_name ?? 'Unassigned' },
    { label: 'Pickup', value: (d: DeliveryWithRelations) => d.pickup_name },
    { label: 'Drop-off', value: (d: DeliveryWithRelations) => d.dropoff_name },
    {
      label: 'Requested Pickup',
      value: (d: DeliveryWithRelations) => (d.requested_pickup_at ? new Date(d.requested_pickup_at).toLocaleString() : ''),
    },
    { label: 'Delivered At', value: (d: DeliveryWithRelations) => (d.delivered_at ? new Date(d.delivered_at).toLocaleString() : '') },
    {
      label: 'SLA Status',
      value: (d: DeliveryWithRelations) => (slaByDeliveryId[d.id] ? slaStatusLabel[slaByDeliveryId[d.id].slaStatus] : ''),
    },
    { label: 'Created At', value: (d: DeliveryWithRelations) => new Date(d.created_at).toLocaleString() },
  ];

  const handleExportCsv = async () => {
    setExporting('csv');
    setExportError(null);
    const metadata = buildExportMetadataLines('Deliveries Export', appliedFiltersDescription, profile?.email ?? 'unknown');
    const csv = buildCsv(visibleDeliveries, exportColumns, metadata);
    const result = await exportCsvFile(`deliveries-${Date.now()}.csv`, csv);
    setExporting(null);
    if (result.error) setExportError(result.error);
  };

  const handleExportPdf = async () => {
    setExporting('pdf');
    setExportError(null);
    const metadata = buildExportMetadataLines('Deliveries Export', appliedFiltersDescription, profile?.email ?? 'unknown');
    const html = buildHtmlTable('Deliveries Export', visibleDeliveries, exportColumns, metadata);
    const result = await exportPdf(html);
    setExporting(null);
    if (result.error) setExportError(result.error);
  };

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Admin / Dispatch"
        title="All Deliveries"
        subtitle={`${visibleDeliveries.length} record${visibleDeliveries.length === 1 ? '' : 's'}`}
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

      <TextInput
        value={searchQuery}
        onChangeText={setSearchQuery}
        placeholder="Search by reference, pickup, drop-off, facility, or courier"
        placeholderTextColor={colors.textMuted}
        style={styles.searchInput}
        accessibilityLabel="Search deliveries"
      />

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

      <View style={styles.filterRow}>
        {dateRangeOptions.map((option) => (
          <Pressable
            key={option.value}
            onPress={() => setDateRangeMode(option.value)}
            style={[styles.filterChip, dateRangeMode === option.value && styles.filterChipSelected]}
          >
            <AppText style={[styles.filterLabel, dateRangeMode === option.value && styles.filterLabelSelected]}>
              {option.label}
            </AppText>
          </Pressable>
        ))}
      </View>

      {dateRangeMode === 'custom' ? (
        <View style={styles.customDateRow}>
          <TextInput
            value={customStart}
            onChangeText={setCustomStart}
            placeholder="Start (YYYY-MM-DD)"
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, styles.customDateInput]}
            accessibilityLabel="Custom date range start"
          />
          <TextInput
            value={customEnd}
            onChangeText={setCustomEnd}
            placeholder="End (YYYY-MM-DD)"
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, styles.customDateInput]}
            accessibilityLabel="Custom date range end"
          />
        </View>
      ) : null}

      <View style={styles.filterRow}>
        {sortOptions.map((option) => (
          <Pressable
            key={option.value}
            onPress={() => setSortBy(option.value)}
            style={[styles.filterChip, sortBy === option.value && styles.filterChipSelected]}
          >
            <AppText style={[styles.filterLabel, sortBy === option.value && styles.filterLabelSelected]}>
              Sort: {option.label}
            </AppText>
          </Pressable>
        ))}
      </View>

      <View style={styles.exportRow}>
        <AppButton
          label="Export CSV"
          variant="outline"
          size="md"
          loading={exporting === 'csv'}
          disabled={exporting !== null || visibleDeliveries.length === 0}
          onPress={handleExportCsv}
        />
        <AppButton
          label="Export PDF"
          variant="outline"
          size="md"
          loading={exporting === 'pdf'}
          disabled={exporting !== null || visibleDeliveries.length === 0}
          onPress={handleExportPdf}
        />
      </View>
      {exportError ? <AppText style={styles.errorText}>{exportError}</AppText> : null}

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : (
        <FlatList
          style={styles.list}
          data={visibleDeliveries}
          keyExtractor={(delivery) => delivery.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + spacing.md }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load(filter)} tintColor={colors.maroon} />
          }
          renderItem={({ item: delivery }) => (
            <DeliverySummaryRow
              delivery={delivery}
              facilityName={delivery.facilities?.name}
              courierName={delivery.couriers?.profiles?.full_name ?? undefined}
              slaStatus={slaByDeliveryId[delivery.id]?.slaStatus}
              onPress={() => router.push(`/admin/delivery/${delivery.id}`)}
            />
          )}
          ListEmptyComponent={
            <AppCard variant="outline">
              <AppText variant="subtitle">No deliveries found</AppText>
              <AppText variant="bodyMuted">Try a different filter or search term.</AppText>
            </AppCard>
          }
        />
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  searchInput: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    color: colors.textPrimary,
    fontSize: 14,
    marginBottom: spacing.md,
  },
  customDateRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  customDateInput: {
    flex: 1,
  },
  exportRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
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
  list: {
    flex: 1,
  },
  listContent: {
    gap: spacing.md,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
