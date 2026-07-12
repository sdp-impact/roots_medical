import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';

import { AppButton, AppCard, AppScreen, AppText, Banner, ConfirmModal, Pill, ScreenHeader } from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import {
  CourierDelivery,
  CourierDeliveryTransitionErrorCode,
  fetchCourierDeliveryDetail,
  updateCourierDeliveryStatus,
} from '@/lib/courierQueries';
import {
  courierNextAction,
  deliveryItemTypeLabel,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from '@/lib/deliveryDisplay';
import { subscribeToDeliveryEvents } from '@/lib/realtime';
import { colors, spacing } from '@/theme';

// Bounds how stale this screen can be if the delivery is reassigned away
// while it's open — see the platform-limitation note on
// subscribeToCourierDeliveries() in src/lib/realtime.ts (the same gap
// applies to a single delivery's visibility, not just the list).
const RECONCILE_INTERVAL_MS = 45000;

const GENERIC_LOAD_ERROR = "We couldn't load your deliveries. Please try again.";
const GENERIC_UPDATE_ERROR = "We couldn't update this delivery. Please try again.";
const NOT_AVAILABLE_ERROR = 'This delivery is no longer available to your account.';

// Maps the RPC's stable error codes to the exact user-facing copy required —
// never the raw code or a database message.
function transitionErrorMessage(code: CourierDeliveryTransitionErrorCode): string {
  switch (code) {
    case 'DELIVERY_NOT_FOUND':
    case 'NOT_A_COURIER':
      return NOT_AVAILABLE_ERROR;
    case 'DELIVERY_LOCKED':
      return 'This delivery has already been completed or cancelled.';
    case 'INVALID_TRANSITION':
      return "This delivery's status changed. Please refresh and try again.";
    default:
      return GENERIC_UPDATE_ERROR;
  }
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function CourierJobDetailScreen() {
  const { deliveryId } = useLocalSearchParams<{ deliveryId: string }>();

  const [delivery, setDelivery] = useState<CourierDelivery | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notAvailable, setNotAvailable] = useState(false);

  const [confirmVisible, setConfirmVisible] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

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

  // The server (courier_get_assigned_deliveries) verifies ownership by
  // filtering on the caller's own courier id — an id for a delivery that
  // exists but belongs to someone else comes back as an empty result, not
  // an error, and reads as "not available" rather than a system failure.
  const load = useCallback(async () => {
    if (!deliveryId || isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    setNotAvailable(false);

    const result = await fetchCourierDeliveryDetail(deliveryId);

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setLoading(false);
    setRefreshing(false);
    hasLoadedOnceRef.current = true;

    if (result.error) {
      console.warn('Failed to load courier delivery detail:', result.error);
      setError(GENERIC_LOAD_ERROR);
      return;
    }

    if (!result.delivery) {
      setNotAvailable(true);
      return;
    }

    setDelivery(result.delivery);
  }, [deliveryId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  useEffect(() => {
    if (!deliveryId) return undefined;
    const unsubscribe = subscribeToDeliveryEvents(deliveryId, load, {
      onConnectionStateChange: handleConnectionStateChange,
      reconcileIntervalMs: RECONCILE_INTERVAL_MS,
    });
    return unsubscribe;
  }, [deliveryId, load, handleConnectionStateChange]);

  const action = delivery ? courierNextAction[delivery.status] : undefined;

  const handleConfirmAction = async () => {
    if (!delivery || !action || updating) return;
    setUpdating(true);
    setUpdateError(null);

    const result = await updateCourierDeliveryStatus(delivery.id, action.nextStatus);

    setUpdating(false);

    if (result.errorCode) {
      setUpdateError(transitionErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to update courier delivery status:', result.error);
      setUpdateError(GENERIC_UPDATE_ERROR);
      return;
    }

    setConfirmVisible(false);
    // Reflects the updated status/timestamps immediately; the Jobs list and
    // the Profile sign-out precheck each refresh independently on their own
    // next focus, so they can't drift from this screen's view.
    if (result.delivery) setDelivery(result.delivery);
  };

  if (loading && !delivery) {
    return (
      <AppScreen>
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      </AppScreen>
    );
  }

  if (notAvailable) {
    return (
      <AppScreen>
        <ScreenHeader eyebrow="Job" title="Delivery" showBack />
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{NOT_AVAILABLE_ERROR}</AppText>
        </AppCard>
      </AppScreen>
    );
  }

  if (error || !delivery) {
    return (
      <AppScreen>
        <ScreenHeader eyebrow="Job" title="Delivery" showBack />
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error ?? GENERIC_LOAD_ERROR}</AppText>
          <AppButton label="Try Again" variant="outline" style={styles.retryButton} onPress={load} />
        </AppCard>
      </AppScreen>
    );
  }

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow={`Job ${delivery.id.slice(0, 8)}`}
        title="Delivery"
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
          <AppText variant="caption">{deliveryItemTypeLabel[delivery.itemType]}</AppText>
        </View>

        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">PICKUP</AppText>
          <AppText variant="body">{delivery.pickupName}</AppText>
          <AppText variant="bodyMuted">
            {delivery.pickupAddress}, {delivery.pickupCity}, {delivery.pickupState} {delivery.pickupZip}
          </AppText>
        </AppCard>

        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">DROP-OFF</AppText>
          <AppText variant="body">{delivery.dropoffName}</AppText>
          <AppText variant="bodyMuted">
            {delivery.dropoffAddress}, {delivery.dropoffCity}, {delivery.dropoffState} {delivery.dropoffZip}
          </AppText>
          <AppText variant="caption">
            {delivery.recipientName} · {delivery.recipientPhone}
          </AppText>
        </AppCard>

        {delivery.itemDescription ? (
          <AppCard variant="panel" style={styles.section}>
            <AppText variant="label">ITEM DESCRIPTION</AppText>
            <AppText variant="body">{delivery.itemDescription}</AppText>
          </AppCard>
        ) : null}

        {delivery.notes ? (
          <AppCard variant="panel" style={styles.section}>
            <AppText variant="label">SPECIAL INSTRUCTIONS</AppText>
            <AppText variant="body">{delivery.notes}</AppText>
          </AppCard>
        ) : null}

        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">TIMELINE</AppText>
          {delivery.scheduledAt ? (
            <AppText variant="bodyMuted">Requested pickup: {formatDateTime(delivery.scheduledAt)}</AppText>
          ) : null}
          {delivery.assignedAt ? (
            <AppText variant="bodyMuted">Assigned: {formatDateTime(delivery.assignedAt)}</AppText>
          ) : null}
          {delivery.pickedUpAt ? (
            <AppText variant="bodyMuted">Picked up: {formatDateTime(delivery.pickedUpAt)}</AppText>
          ) : null}
          {delivery.deliveredAt ? (
            <AppText variant="bodyMuted">Delivered: {formatDateTime(delivery.deliveredAt)}</AppText>
          ) : null}
        </AppCard>

        {action ? (
          <AppButton
            label={action.buttonLabel}
            size="lg"
            fullWidth
            style={styles.actionButton}
            onPress={() => {
              setUpdateError(null);
              setConfirmVisible(true);
            }}
          />
        ) : null}
      </ScrollView>

      {action ? (
        <ConfirmModal
          visible={confirmVisible}
          title={action.confirmTitle}
          message={action.confirmMessage}
          primaryLabel={action.buttonLabel}
          primaryLoading={updating}
          onPrimary={handleConfirmAction}
          secondaryLabel="Cancel"
          onSecondary={updating ? undefined : () => setConfirmVisible(false)}
          error={updateError}
        />
      ) : null}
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
  section: {
    marginBottom: spacing.lg,
    gap: spacing.xs,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  retryButton: {
    marginTop: spacing.sm,
  },
  actionButton: {
    marginTop: spacing.md,
    marginBottom: spacing.xl,
  },
});
