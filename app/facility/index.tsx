import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { AppButton, AppCard, AppScreen, AppText, DeliverySummaryRow, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { fetchFacilityDashboardData, FacilityDashboardStats } from '@/lib/deliveryQueries';
import { colors, spacing } from '@/theme';
import { Delivery } from '@/types/db';

const EMPTY_STATS: FacilityDashboardStats = {
  activeCount: 0,
  deliveredThisMonthCount: 0,
  exceptionCount: 0,
};

export default function FacilityDashboard() {
  const { profile, signOut } = useAuth();
  const [stats, setStats] = useState<FacilityDashboardStats>(EMPTY_STATS);
  const [recentDeliveries, setRecentDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!profile?.facility_id) {
      setLoading(false);
      return;
    }
    setError(null);
    const result = await fetchFacilityDashboardData(profile.facility_id);
    setStats(result.stats);
    setRecentDeliveries(result.recentDeliveries);
    setError(result.error);
    setLoading(false);
  }, [profile?.facility_id]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <AppScreen>
      <ScreenHeader
        eyebrow="Facility Portal"
        title="Dashboard"
        subtitle={profile?.full_name ? `Signed in as ${profile.full_name}` : undefined}
        rightAction={
          <Ionicons
            name="log-out-outline"
            size={22}
            color={colors.textSecondary}
            onPress={() => signOut()}
          />
        }
      />

      <AppButton
        label="Request New Delivery"
        size="lg"
        fullWidth
        onPress={() => router.push('/facility/new-delivery')}
      />

      {!profile?.facility_id ? (
        <AppCard variant="outline" style={styles.noticeCard}>
          <AppText variant="bodyMuted">
            Your account is not linked to a facility yet. Contact an administrator.
          </AppText>
        </AppCard>
      ) : loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : (
        <>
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
              <AppText variant="caption">DELIVERED (MONTH)</AppText>
              <AppText variant="heading">{stats.deliveredThisMonthCount}</AppText>
            </AppCard>
            <AppCard variant="slate" style={styles.statCard}>
              <AppText variant="caption">EXCEPTIONS</AppText>
              <AppText variant="heading" color={stats.exceptionCount > 0 ? colors.danger : undefined}>
                {stats.exceptionCount}
              </AppText>
            </AppCard>
          </View>

          <View style={styles.sectionHeaderRow}>
            <AppText variant="title">Recent Deliveries</AppText>
            <AppText variant="label" onPress={() => router.push('/facility/deliveries')}>
              VIEW ALL
            </AppText>
          </View>

          {recentDeliveries.length === 0 ? (
            <AppCard variant="outline">
              <AppText variant="bodyMuted">No deliveries yet. Requests you submit will show up here.</AppText>
            </AppCard>
          ) : (
            <View style={styles.list}>
              {recentDeliveries.map((delivery) => (
                <DeliverySummaryRow
                  key={delivery.id}
                  delivery={delivery}
                  onPress={() => router.push(`/facility/delivery/${delivery.id}`)}
                />
              ))}
            </View>
          )}
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  statsRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: spacing.xl,
    marginBottom: spacing['2xl'],
  },
  statCard: {
    flex: 1,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  list: {
    gap: spacing.md,
  },
  loading: {
    marginTop: spacing['2xl'],
  },
  noticeCard: {
    marginTop: spacing.xl,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
