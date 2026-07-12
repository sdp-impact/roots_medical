import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import {
  AppButton,
  AppCard,
  AppScreen,
  AppText,
  Banner,
  EventTimeline,
  Pill,
  ProofReviewSection,
  ScreenHeader,
} from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import {
  AdminAssignErrorCode,
  AssignableCourier,
  DeliveryWithRelations,
  assignCourierToDelivery,
  fetchActiveCouriers,
  fetchAdminDeliveryDetail,
} from '@/lib/adminQueries';
import {
  deliveryItemTypeLabel,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from '@/lib/deliveryDisplay';
import { subscribeToDeliveryEvents } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';
import { DeliveryEvent } from '@/types/db';

const GENERIC_ASSIGN_ERROR = "We couldn't update this delivery. Please try again.";

// Maps the RPC's stable error codes to friendly copy — never the raw code.
function assignErrorMessage(code: AdminAssignErrorCode): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to assign this delivery.";
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available.';
    case 'DELIVERY_LOCKED':
      return 'This delivery has already been completed or cancelled.';
    case 'COURIER_NOT_FOUND':
      return 'That courier is no longer available. Please choose another.';
    default:
      return GENERIC_ASSIGN_ERROR;
  }
}

export default function AdminDeliveryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const [delivery, setDelivery] = useState<DeliveryWithRelations | null>(null);
  const [events, setEvents] = useState<DeliveryEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pickerVisible, setPickerVisible] = useState(false);
  const [couriers, setCouriers] = useState<AssignableCourier[]>([]);
  const [couriersLoading, setCouriersLoading] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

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
    if (!id || isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const result = await fetchAdminDeliveryDetail(id);

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setDelivery(result.delivery);
    setEvents(result.events);
    setError(result.error);
    setLoading(false);
    setRefreshing(false);
    hasLoadedOnceRef.current = true;
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // Live: covers both the delivery row itself (status/assignment changed by
  // this or another admin, or by the courier) and its timeline. No
  // reconcileIntervalMs — admin RLS is unconditional, so this screen never
  // silently loses visibility of the delivery it's already showing.
  useEffect(() => {
    if (!id) return undefined;
    const unsubscribe = subscribeToDeliveryEvents(id, load, {
      onConnectionStateChange: handleConnectionStateChange,
    });
    return unsubscribe;
  }, [id, load, handleConnectionStateChange]);

  const openPicker = async () => {
    setAssignError(null);
    setPickerVisible(true);
    setCouriersLoading(true);
    const result = await fetchActiveCouriers();
    setCouriers(result.couriers);
    setCouriersLoading(false);
    if (result.error) setAssignError(result.error);
  };

  const handleAssign = async (courier: AssignableCourier) => {
    if (!delivery || assigning) return;
    setAssigning(true);
    setAssignError(null);

    const result = await assignCourierToDelivery(delivery.id, courier.id);

    setAssigning(false);

    if (result.errorCode) {
      setAssignError(assignErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to assign courier:', result.error);
      setAssignError(GENERIC_ASSIGN_ERROR);
      return;
    }

    setPickerVisible(false);
    await load();
  };

  if (loading && !delivery) {
    return (
      <AppScreen>
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      </AppScreen>
    );
  }

  if (error || !delivery) {
    return (
      <AppScreen>
        <ScreenHeader eyebrow="Delivery" title="Delivery Record" showBack />
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error ?? 'Delivery not found.'}</AppText>
        </AppCard>
      </AppScreen>
    );
  }

  const courierName = delivery.couriers?.profiles?.full_name;

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow={`Delivery ${delivery.id.slice(0, 8)}`}
        title="Delivery Record"
        showBack
        rightAction={
          <Pill label={deliveryStatusLabel[delivery.status]} tone={deliveryStatusTone[delivery.status]} />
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

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.maroon} />}
      >
        <View style={styles.badgeRow}>
          <Pill
            label={deliveryUrgencyLabel[delivery.urgency]}
            tone={deliveryUrgencyTone[delivery.urgency]}
            outlined={delivery.urgency === 'stat'}
          />
          <AppText variant="caption">{deliveryItemTypeLabel[delivery.item_type]}</AppText>
        </View>

        <View style={styles.grid}>
          <AppCard variant="panel" style={styles.gridCard}>
            <AppText variant="label">FACILITY</AppText>
            <AppText variant="body">{delivery.facilities?.name ?? 'Unknown'}</AppText>
          </AppCard>
          <AppCard variant="panel" style={styles.gridCard}>
            <AppText variant="label">COURIER</AppText>
            <AppText variant="body">{courierName ?? 'Unassigned'}</AppText>
            {delivery.status !== 'delivered' && delivery.status !== 'cancelled' ? (
              <AppButton
                label={courierName ? 'Reassign Courier' : 'Assign Courier'}
                variant="outline"
                style={styles.assignButton}
                onPress={openPicker}
              />
            ) : null}
          </AppCard>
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

        <ProofReviewSection
          deliveryId={delivery.id}
          courierConfirmed={delivery.courier_confirmed}
          recipientName={delivery.recipient_name}
          deliveryNotes={delivery.delivery_notes}
          proofVerifiedAt={delivery.proof_verified_at}
          proofVerifiedByName={courierName}
        />

        <View style={styles.section}>
          <AppText variant="title" style={styles.sectionTitle}>
            Chain of Custody
          </AppText>
          <EventTimeline events={events} />
        </View>
      </ScrollView>

      <Modal
        visible={pickerVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setPickerVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <AppText variant="title">Select Courier</AppText>
              <Ionicons
                name="close"
                size={22}
                color={colors.textSecondary}
                onPress={() => setPickerVisible(false)}
              />
            </View>

            {assignError ? (
              <AppCard variant="outline" style={styles.noticeCard}>
                <AppText style={styles.errorText}>{assignError}</AppText>
              </AppCard>
            ) : null}

            {couriersLoading ? (
              <ActivityIndicator color={colors.maroon} style={styles.loading} />
            ) : couriers.length === 0 ? (
              <AppText variant="bodyMuted">No active couriers available.</AppText>
            ) : (
              <ScrollView style={styles.courierList} showsVerticalScrollIndicator={false}>
                {couriers.map((courier) => (
                  <Pressable
                    key={courier.id}
                    style={styles.courierRow}
                    disabled={assigning}
                    onPress={() => handleAssign(courier)}
                  >
                    <View>
                      <AppText variant="subtitle">{courier.profiles?.full_name ?? 'Unnamed Courier'}</AppText>
                      <AppText variant="caption">
                        {[courier.vehicle_make, courier.vehicle_model].filter(Boolean).join(' ') ||
                          'No vehicle on file'}
                      </AppText>
                    </View>
                    {assigning ? (
                      <ActivityIndicator color={colors.maroon} />
                    ) : (
                      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                    )}
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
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
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.xl,
  },
  grid: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  gridCard: {
    flex: 1,
  },
  assignButton: {
    marginTop: spacing.xs,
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
  noticeCard: {
    marginBottom: spacing.md,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(7, 16, 22, 0.7)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.backgroundAlt,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.xl,
    maxHeight: '70%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  courierList: {
    gap: spacing.sm,
  },
  courierRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    marginBottom: spacing.sm,
  },
});
