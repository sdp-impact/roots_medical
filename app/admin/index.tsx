import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { AppCard, AppScreen, AppText, Banner, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import { AdminDashboardStats, RecentActivityEvent, fetchAdminDashboardData } from '@/lib/adminQueries';
import { formatDeliveryEventLabel } from '@/lib/deliveryDisplay';
import { subscribeToAdminDeliveries } from '@/lib/realtime';
import { colors, spacing } from '@/theme';

const EMPTY_STATS: AdminDashboardStats = {
  activeCount: 0,
  requestedCount: 0,
  inProgressCount: 0,
  deliveredTodayCount: 0,
  exceptionCount: 0,
  activeCourierCount: 0,
};

function formatTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function AdminDashboard() {
  const { signOut } = useAuth();
  const [stats, setStats] = useState<AdminDashboardStats>(EMPTY_STATS);
  const [recentActivity, setRecentActivity] = useState<RecentActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { showConnectionWarning, handleConnectionStateChange } = useConnectionWarning();
  const isFetchingRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const result = await fetchAdminDashboardData();

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setStats(result.stats);
    setRecentActivity(result.recentActivity);
    setError(result.error);
    setLoading(false);
    setRefreshing(false);
    hasLoadedOnceRef.current = true;
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Live: any delivery or delivery_events change (assignment, status
  // transition, new request) triggers a scoped metrics + activity refetch.
  // Debounced inside subscribeToAdminDeliveries so one workflow transition
  // (which touches both tables) only causes one refetch.
  useEffect(() => {
    const unsubscribe = subscribeToAdminDeliveries(load, {
      onConnectionStateChange: handleConnectionStateChange,
    });
    return unsubscribe;
  }, [load, handleConnectionStateChange]);

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Admin / Dispatch"
        title="Dispatch Board"
        subtitle="Live overview of active operations."
        rightAction={
          <Ionicons
            name="log-out-outline"
            size={22}
            color={colors.textSecondary}
            onPress={() => signOut()}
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

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.maroon} />
          }
        >
          {error ? (
            <AppCard variant="outline" style={styles.noticeCard}>
              <AppText style={styles.errorText}>{error}</AppText>
            </AppCard>
          ) : null}

          <View style={styles.statsRow}>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">ACTIVE</AppText>
              <AppText variant="heading">{stats.activeCount}</AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">REQUESTED</AppText>
              <AppText variant="heading">{stats.requestedCount}</AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">IN PROGRESS</AppText>
              <AppText variant="heading">{stats.inProgressCount}</AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">DELIVERED TODAY</AppText>
              <AppText variant="heading">{stats.deliveredTodayCount}</AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">EXCEPTIONS</AppText>
              <AppText variant="heading" color={stats.exceptionCount > 0 ? colors.danger : undefined}>
                {stats.exceptionCount}
              </AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">ACTIVE COURIERS</AppText>
              <AppText variant="heading">{stats.activeCourierCount}</AppText>
            </AppCard>
          </View>

          <View style={styles.linkRow}>
            <AppText variant="title" onPress={() => router.push('/admin/deliveries')}>
              All Deliveries →
            </AppText>
            <AppText variant="title" onPress={() => router.push('/admin/couriers')}>
              Couriers →
            </AppText>
          </View>

          <AppText variant="title" style={styles.sectionTitle}>
            Recent Activity
          </AppText>

          {recentActivity.length === 0 ? (
            <AppCard variant="outline">
              <AppText variant="bodyMuted">No delivery activity yet.</AppText>
            </AppCard>
          ) : (
            <View style={styles.list}>
              {recentActivity.map((event) => (
                <AppCard
                  key={event.id}
                  variant="panel"
                  onPress={
                    event.deliveries ? () => router.push(`/admin/delivery/${event.deliveries!.id}`) : undefined
                  }
                >
                  <AppText variant="subtitle">{formatDeliveryEventLabel(event.event_type)}</AppText>
                  {event.deliveries ? (
                    <AppText variant="bodyMuted">
                      {event.deliveries.pickup_name} → {event.deliveries.dropoff_name}
                    </AppText>
                  ) : null}
                  <AppText variant="caption">{formatTime(event.created_at)}</AppText>
                </AppCard>
              ))}
            </View>
          )}
        </ScrollView>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  loading: {
    marginTop: spacing['2xl'],
  },
  scrollContent: {
    paddingBottom: spacing['3xl'],
  },
  noticeCard: {
    marginTop: spacing.xl,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
    marginTop: spacing.xl,
    marginBottom: spacing.xl,
  },
  statCard: {
    flexBasis: '47%',
    flexGrow: 1,
  },
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: spacing['2xl'],
  },
  sectionTitle: {
    marginBottom: spacing.md,
  },
  list: {
    gap: spacing.md,
  },
});
