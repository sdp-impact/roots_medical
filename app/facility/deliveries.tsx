import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet } from 'react-native';
import { router } from 'expo-router';

import { AppCard, AppScreen, AppText, DeliverySummaryRow, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { colors, spacing } from '@/theme';
import { Delivery } from '@/types/db';

export default function FacilityDeliveriesScreen() {
  const { profile } = useAuth();
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!profile?.facility_id) {
        setLoading(false);
        return;
      }

      if (isRefresh) setRefreshing(true);
      setError(null);

      const { data, error: queryError } = await supabase
        .from('deliveries')
        .select('*')
        .eq('facility_id', profile.facility_id)
        .order('created_at', { ascending: false });

      if (queryError) {
        setError(queryError.message);
      } else {
        setDeliveries(data ?? []);
      }

      setLoading(false);
      setRefreshing(false);
    },
    [profile?.facility_id]
  );

  useEffect(() => {
    load();
  }, [load]);

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Facility Portal"
        title="Deliveries"
        subtitle="All requests, active and completed."
        showBack
      />

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : deliveries.length === 0 ? (
        <AppCard variant="outline">
          <AppText variant="subtitle">No deliveries yet</AppText>
          <AppText variant="bodyMuted">Requests you submit will show up here.</AppText>
        </AppCard>
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.maroon} />
          }
        >
          {deliveries.map((delivery) => (
            <DeliverySummaryRow
              key={delivery.id}
              delivery={delivery}
              onPress={() => router.push(`/facility/delivery/${delivery.id}`)}
            />
          ))}
        </ScrollView>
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
    paddingBottom: spacing['3xl'],
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
