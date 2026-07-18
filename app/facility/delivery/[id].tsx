import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import {
  AppCard,
  AppScreen,
  AppText,
  EventTimeline,
  Pill,
  ProofReviewSection,
  ScreenHeader,
  TrackingLinkManager,
} from '@/components';
import { supabase } from '@/lib/supabase';
import {
  deliveryItemTypeLabel,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from '@/lib/deliveryDisplay';
import { colors, spacing } from '@/theme';
import { Delivery, DeliveryEvent } from '@/types/db';

export default function FacilityDeliveryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [events, setEvents] = useState<DeliveryEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setError(null);

    const [deliveryResult, eventsResult] = await Promise.all([
      supabase.from('deliveries').select('*').eq('id', id).single(),
      supabase
        .from('delivery_events')
        .select('*')
        .eq('delivery_id', id)
        .order('created_at', { ascending: true }),
    ]);

    if (deliveryResult.error) {
      setError(deliveryResult.error.message);
    } else {
      setDelivery(deliveryResult.data);
    }

    if (!eventsResult.error) {
      setEvents(eventsResult.data ?? []);
    }

    setLoading(false);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <AppScreen>
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      </AppScreen>
    );
  }

  if (error || !delivery) {
    return (
      <AppScreen>
        <ScreenHeader eyebrow="Delivery" title="Delivery Detail" showBack />
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error ?? 'Delivery not found.'}</AppText>
        </AppCard>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <ScreenHeader
        eyebrow={`Delivery ${delivery.id.slice(0, 8)}`}
        title="Delivery Detail"
        showBack
        rightAction={
          <Pill label={deliveryStatusLabel[delivery.status]} tone={deliveryStatusTone[delivery.status]} />
        }
      />

      <View style={styles.badgeRow}>
        <Pill
          label={deliveryUrgencyLabel[delivery.urgency]}
          tone={deliveryUrgencyTone[delivery.urgency]}
          outlined={delivery.urgency === 'stat'}
        />
        <AppText variant="caption">{deliveryItemTypeLabel[delivery.item_type]}</AppText>
      </View>

      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">PICKUP</AppText>
        <AppText variant="body">{delivery.pickup_name}</AppText>
        <AppText variant="bodyMuted">
          {delivery.pickup_address}, {delivery.pickup_city}, {delivery.pickup_state} {delivery.pickup_zip}
        </AppText>
        <AppText variant="caption">
          {delivery.pickup_contact_name} · {delivery.pickup_contact_phone}
        </AppText>
      </AppCard>

      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">DROP-OFF</AppText>
        <AppText variant="body">{delivery.dropoff_name}</AppText>
        <AppText variant="bodyMuted">
          {delivery.dropoff_address}, {delivery.dropoff_city}, {delivery.dropoff_state}{' '}
          {delivery.dropoff_zip}
        </AppText>
        <AppText variant="caption">
          {delivery.dropoff_contact_name} · {delivery.dropoff_contact_phone}
        </AppText>
      </AppCard>

      {delivery.item_description ? (
        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">ITEM DESCRIPTION</AppText>
          <AppText variant="body">{delivery.item_description}</AppText>
        </AppCard>
      ) : null}

      {delivery.special_instructions ? (
        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">SPECIAL INSTRUCTIONS</AppText>
          <AppText variant="body">{delivery.special_instructions}</AppText>
        </AppCard>
      ) : null}

      {delivery.status === 'cancelled' && delivery.cancellation_reason ? (
        <AppCard variant="outline" style={styles.section}>
          <AppText variant="label">CANCELLATION REASON</AppText>
          <AppText variant="body">{delivery.cancellation_reason}</AppText>
        </AppCard>
      ) : null}

      <ProofReviewSection
        deliveryId={delivery.id}
        courierConfirmed={delivery.courier_confirmed}
        recipientName={delivery.recipient_name}
        deliveryNotes={delivery.delivery_notes}
        proofVerifiedAt={delivery.proof_verified_at}
      />

      <TrackingLinkManager deliveryId={delivery.id} />

      <View style={styles.section}>
        <AppText variant="title" style={styles.sectionTitle}>
          Chain of Custody
        </AppText>
        <EventTimeline events={events} />
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  loading: {
    marginTop: spacing['2xl'],
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.xl,
  },
  section: {
    marginBottom: spacing.xl,
    gap: spacing.sm,
  },
  sectionTitle: {
    marginBottom: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
});
