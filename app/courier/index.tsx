import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton, AppCard, AppScreen, AppText, Banner, BannerData, Pill, ScreenHeader } from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import { CourierDelivery, fetchCourierDeliveries } from '@/lib/courierQueries';
import {
  ACTIVE_DELIVERY_STATUSES,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from '@/lib/deliveryDisplay';
import { subscribeToCourierDeliveries } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';

const GENERIC_LOAD_ERROR = "We couldn't load your deliveries. Please try again.";
// Bounds how stale a "reassigned away" delivery can appear on screen — see
// the platform-limitation note on subscribeToCourierDeliveries().
const RECONCILE_INTERVAL_MS = 45000;
const HIGHLIGHT_DURATION_MS = 6000;

function isActive(delivery: CourierDelivery): boolean {
  return ACTIVE_DELIVERY_STATUSES.includes(delivery.status);
}

// Diffs two successive fetches of the courier's full delivery list into
// user-facing banner events. Only reachable from real changes the caller
// observed itself (never from raw realtime payloads), so this stays
// consistent with the RPC-normalized CourierDelivery shape by construction.
function detectBannerEvents(prev: CourierDelivery[], next: CourierDelivery[]): BannerData[] {
  const prevById = new Map(prev.map((d) => [d.id, d]));
  const nextById = new Map(next.map((d) => [d.id, d]));
  const events: BannerData[] = [];

  for (const delivery of next) {
    if (!prevById.has(delivery.id)) {
      events.push({
        id: `new:${delivery.id}`,
        title: 'New delivery assigned',
        message: `${delivery.pickupName} → ${delivery.dropoffName}`,
        tone: 'info',
      });
    }
  }

  for (const delivery of prev) {
    if (!nextById.has(delivery.id)) {
      events.push({
        id: `removed:${delivery.id}`,
        title: 'Delivery reassigned',
        message: `${delivery.pickupName} → ${delivery.dropoffName} is no longer assigned to you.`,
        tone: 'warning',
      });
    }
  }

  for (const delivery of next) {
    const previous = prevById.get(delivery.id);
    if (previous && previous.status !== 'cancelled' && delivery.status === 'cancelled') {
      events.push({
        id: `cancelled:${delivery.id}`,
        title: 'Delivery cancelled',
        message: `${delivery.pickupName} → ${delivery.dropoffName} was cancelled.`,
        tone: 'warning',
      });
    }
  }

  return events;
}

function eventPriority(event: BannerData): number {
  if (event.id.startsWith('new:')) return 0;
  if (event.id.startsWith('cancelled:')) return 1;
  return 2;
}

function JobRow({
  delivery,
  highlighted,
  onPress,
}: {
  delivery: CourierDelivery;
  highlighted: boolean;
  onPress: () => void;
}) {
  return (
    <AppCard variant="panel" onPress={onPress} style={highlighted ? styles.highlightedCard : undefined}>
      <View style={styles.topRow}>
        <Pill
          label={deliveryUrgencyLabel[delivery.urgency]}
          tone={deliveryUrgencyTone[delivery.urgency]}
          outlined={delivery.urgency === 'stat'}
        />
        <Pill label={deliveryStatusLabel[delivery.status]} tone={deliveryStatusTone[delivery.status]} />
      </View>
      <AppText variant="subtitle">
        {delivery.pickupName} → {delivery.dropoffName}
      </AppText>
      <AppText variant="caption">
        {delivery.dropoffCity}, {delivery.dropoffState}
      </AppText>
    </AppCard>
  );
}

export default function CourierJobsScreen() {
  const insets = useSafeAreaInsets();
  const [deliveries, setDeliveries] = useState<CourierDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<BannerData | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const { showConnectionWarning, handleConnectionStateChange } = useConnectionWarning();

  const isFetchingRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasLoadedOnceRef = useRef(false);
  const previousDeliveriesRef = useRef<CourierDelivery[]>([]);
  const shownEventKeysRef = useRef(new Set<string>());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Same call powers the initial load, focus-triggered refresh, realtime
  // invalidation, periodic reconciliation, and manual pull-to-refresh —
  // isFetchingRef prevents any of those from overlapping.
  const load = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const result = await fetchCourierDeliveries();

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setLoading(false);
    setRefreshing(false);

    if (result.error) {
      console.warn('Failed to load courier deliveries:', result.error);
      setError(GENERIC_LOAD_ERROR);
      hasLoadedOnceRef.current = true;
      return;
    }

    if (hasLoadedOnceRef.current) {
      const events = detectBannerEvents(previousDeliveriesRef.current, result.deliveries).filter(
        (event) => !shownEventKeysRef.current.has(event.id)
      );
      events.forEach((event) => shownEventKeysRef.current.add(event.id));

      if (events.length > 0) {
        events.sort((a, b) => eventPriority(a) - eventPriority(b));
        const topEvent = events[0];
        setNotification(topEvent);

        if (topEvent.id.startsWith('new:')) {
          const newDeliveryId = topEvent.id.slice('new:'.length);
          setHighlightedId(newDeliveryId);
          if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
          highlightTimerRef.current = setTimeout(() => setHighlightedId(null), HIGHLIGHT_DURATION_MS);
        }
      }
    }

    previousDeliveriesRef.current = result.deliveries;
    hasLoadedOnceRef.current = true;
    setDeliveries(result.deliveries);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  useEffect(() => {
    const unsubscribe = subscribeToCourierDeliveries(load, {
      onConnectionStateChange: handleConnectionStateChange,
      reconcileIntervalMs: RECONCILE_INTERVAL_MS,
    });
    return unsubscribe;
  }, [load, handleConnectionStateChange]);

  const active = deliveries.filter(isActive);
  const completed = deliveries.filter((d) => !isActive(d));

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Courier"
        title="Jobs"
        rightAction={
          <Ionicons
            name="person-circle-outline"
            size={24}
            color={colors.textSecondary}
            onPress={() => router.push('/courier/profile')}
          />
        }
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

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline" style={styles.section}>
          <AppText style={styles.errorText}>{error}</AppText>
          <AppButton label="Try Again" variant="outline" style={styles.retryButton} onPress={load} />
        </AppCard>
      ) : (
        <ScrollView
          style={styles.scroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.md }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.maroon} />
          }
        >
          <View style={styles.section}>
            <AppText variant="title" style={styles.sectionTitle}>
              Active Deliveries
            </AppText>
            {active.length === 0 ? (
              <AppCard variant="outline">
                <AppText variant="subtitle">No active deliveries</AppText>
                <AppText variant="bodyMuted">New deliveries assigned to you will appear here.</AppText>
              </AppCard>
            ) : (
              <View style={styles.list}>
                {active.map((delivery) => (
                  <JobRow
                    key={delivery.id}
                    delivery={delivery}
                    highlighted={delivery.id === highlightedId}
                    onPress={() => router.push(`/courier/jobs/${delivery.id}`)}
                  />
                ))}
              </View>
            )}
          </View>

          <View style={styles.section}>
            <AppText variant="title" style={styles.sectionTitle}>
              Completed Deliveries
            </AppText>
            {completed.length === 0 ? (
              <AppCard variant="outline">
                <AppText variant="subtitle">No completed deliveries yet</AppText>
              </AppCard>
            ) : (
              <View style={styles.list}>
                {completed.map((delivery) => (
                  <JobRow
                    key={delivery.id}
                    delivery={delivery}
                    highlighted={false}
                    onPress={() => router.push(`/courier/jobs/${delivery.id}`)}
                  />
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  loading: {
    marginTop: spacing['2xl'],
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    // paddingBottom is set inline above (insets.bottom + spacing.md).
  },
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    marginBottom: spacing.md,
  },
  list: {
    gap: spacing.md,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  highlightedCard: {
    borderColor: colors.maroon,
    borderWidth: 1,
    backgroundColor: colors.maroonSoft,
    borderRadius: radius.lg,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  retryButton: {
    marginTop: spacing.sm,
  },
});
