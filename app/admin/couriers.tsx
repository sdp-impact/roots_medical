import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AppCard, AppScreen, AppText, ScreenHeader } from '@/components';
import { CourierWithProfile, fetchAdminCouriers } from '@/lib/adminQueries';
import { colors, radius, spacing } from '@/theme';

function formatLastLocation(iso: string | null) {
  if (!iso) return 'No location reported';
  return `Last seen ${new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

export default function AdminCouriersScreen() {
  const [couriers, setCouriers] = useState<CourierWithProfile[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const result = await fetchAdminCouriers();
    setCouriers(result.couriers);
    setCounts(result.activeDeliveryCounts);
    setError(result.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <AppScreen>
      <ScreenHeader
        eyebrow="Admin / Dispatch"
        title="Couriers"
        subtitle={`${couriers.length} on file`}
        showBack
      />

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : couriers.length === 0 ? (
        <AppCard variant="outline">
          <AppText variant="subtitle">No couriers yet</AppText>
          <AppText variant="bodyMuted">Couriers appear here once their profile is created.</AppText>
        </AppCard>
      ) : (
        <View style={styles.list}>
          {couriers.map((courier) => (
            <AppCard key={courier.id} variant="panel">
              <View style={styles.row}>
                <View style={styles.info}>
                  <AppText variant="subtitle">{courier.profiles?.full_name ?? 'Unnamed Courier'}</AppText>
                  <AppText variant="caption">
                    {courier.profiles?.email}
                    {courier.profiles?.phone ? ` · ${courier.profiles.phone}` : ''}
                  </AppText>
                </View>
                <View
                  style={[
                    styles.statusDot,
                    { backgroundColor: courier.active ? colors.success : colors.textMuted },
                  ]}
                />
              </View>
              <AppText variant="bodyMuted">
                {[courier.vehicle_make, courier.vehicle_model].filter(Boolean).join(' ') ||
                  'No vehicle on file'}
              </AppText>
              <View style={styles.metaRow}>
                <AppText variant="caption">{courier.active ? 'Active' : 'Inactive'}</AppText>
                <AppText variant="caption">{counts[courier.id] ?? 0} active deliveries</AppText>
              </View>
              <AppText variant="caption">{formatLastLocation(courier.last_location_at)}</AppText>
            </AppCard>
          ))}
        </View>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  loading: {
    marginTop: spacing['2xl'],
  },
  list: {
    gap: spacing.md,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  info: {
    gap: 2,
    flex: 1,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: radius.pill,
    marginTop: 6,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
