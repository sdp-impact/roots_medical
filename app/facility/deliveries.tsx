import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, TextInput } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppCard, AppScreen, AppText, DeliverySummaryRow, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { colors, radius, spacing } from '@/theme';
import { Delivery } from '@/types/db';

// Phase 8: client-side search over the facility's own already-fetched
// deliveries — the same pattern as the admin deliveries screen's search bar
// (see app/admin/deliveries.tsx), scoped down to what a facility user needs
// (no export/SLA/sort controls, which are admin-only per the Phase 8 brief).
function matchesSearch(delivery: Delivery, query: string): boolean {
  if (!query.trim()) return true;
  const q = query.trim().toLowerCase();
  const haystack = [delivery.id, delivery.pickup_name, delivery.dropoff_name, delivery.dropoff_contact_name]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export default function FacilityDeliveriesScreen() {
  const { profile } = useAuth();
  const insets = useSafeAreaInsets();
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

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

  const visibleDeliveries = useMemo(
    () => deliveries.filter((d) => matchesSearch(d, searchQuery)),
    [deliveries, searchQuery]
  );

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Facility Portal"
        title="Deliveries"
        subtitle="All requests, active and completed."
        showBack
      />

      {deliveries.length > 0 ? (
        <TextInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search by reference, pickup, or recipient"
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
          accessibilityLabel="Search deliveries"
        />
      ) : null}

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
      ) : visibleDeliveries.length === 0 ? (
        <AppCard variant="outline">
          <AppText variant="subtitle">No matching deliveries</AppText>
          <AppText variant="bodyMuted">Try a different search term.</AppText>
        </AppCard>
      ) : (
        <FlatList
          style={styles.listContainer}
          data={visibleDeliveries}
          keyExtractor={(delivery) => delivery.id}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.md }]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.maroon} />
          }
          renderItem={({ item: delivery }) => (
            <DeliverySummaryRow delivery={delivery} onPress={() => router.push(`/facility/delivery/${delivery.id}`)} />
          )}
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
  loading: {
    marginTop: spacing['2xl'],
  },
  listContainer: {
    flex: 1,
  },
  list: {
    gap: spacing.md,
    // paddingBottom is set inline above (insets.bottom + spacing.md).
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
