import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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
  TrackingLinkManager,
} from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import {
  AdminAssignErrorCode,
  AdminCancelErrorCode,
  AdminResolveExceptionErrorCode,
  AssignableCourier,
  DeliveryWithRelations,
  SlaOverviewRow,
  assignCourierToDelivery,
  cancelDelivery,
  fetchActiveCouriers,
  fetchAdminDeliveryDetail,
  fetchSlaOverview,
  resolveException,
} from '@/lib/adminQueries';
import {
  courierAvailabilityLabel,
  courierAvailabilityTone,
  deliveryItemTypeLabel,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
  exceptionTypeLabel,
  slaStatusLabel,
  slaStatusTone,
} from '@/lib/deliveryDisplay';
import { subscribeToDeliveryEvents } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';
import { DeliveryEvent, DeliveryStatus, ExceptionRecord } from '@/types/db';

const GENERIC_ASSIGN_ERROR = "We couldn't update this delivery. Please try again.";
const GENERIC_CANCEL_ERROR = "We couldn't cancel this delivery. Please try again.";
const GENERIC_RESOLVE_ERROR = "We couldn't resolve this exception. Please try again.";

// The status a resolved exception resumes into, if the delivery's status at
// the time of the exception wasn't itself a resumable one (e.g. an
// exception recorded before Phase 8, with no delivery_status_at_time on
// record). admin_resolve_exception() requires one of these four statuses.
const RESUMABLE_STATUSES: DeliveryStatus[] = [
  'assigned',
  'en_route_to_pickup',
  'picked_up',
  'en_route_to_dropoff',
];
const DEFAULT_RESUME_STATUS: DeliveryStatus = 'assigned';

function resumeStatusFor(exception: ExceptionRecord): DeliveryStatus {
  if (exception.delivery_status_at_time && RESUMABLE_STATUSES.includes(exception.delivery_status_at_time)) {
    return exception.delivery_status_at_time;
  }
  return DEFAULT_RESUME_STATUS;
}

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

function cancelErrorMessage(code: AdminCancelErrorCode): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to cancel this delivery.";
    case 'REASON_REQUIRED':
      return 'A cancellation reason is required.';
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available.';
    case 'DELIVERY_LOCKED':
      return 'This delivery has already been completed or cancelled.';
    default:
      return GENERIC_CANCEL_ERROR;
  }
}

function resolveErrorMessage(code: AdminResolveExceptionErrorCode): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to resolve this exception.";
    case 'EXCEPTION_NOT_FOUND':
      return 'This exception is no longer available.';
    case 'DELIVERY_NOT_IN_EXCEPTION':
      return 'This delivery is no longer in an exception state.';
    case 'INVALID_RESUME_STATUS':
      return "This delivery can't resume from its prior status. Contact support.";
    default:
      return GENERIC_RESOLVE_ERROR;
  }
}

export default function AdminDeliveryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();

  const [delivery, setDelivery] = useState<DeliveryWithRelations | null>(null);
  const [events, setEvents] = useState<DeliveryEvent[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pickerVisible, setPickerVisible] = useState(false);
  const [couriers, setCouriers] = useState<AssignableCourier[]>([]);
  const [couriersLoading, setCouriersLoading] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignReason, setAssignReason] = useState('');

  const [cancelModalVisible, setCancelModalVisible] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const [resolvingExceptionId, setResolvingExceptionId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [slaRow, setSlaRow] = useState<SlaOverviewRow | null>(null);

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

    const [result, slaResult] = await Promise.all([fetchAdminDeliveryDetail(id), fetchSlaOverview()]);

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setDelivery(result.delivery);
    setEvents(result.events);
    setExceptions(result.exceptions);
    setError(result.error);
    setSlaRow(slaResult.deliveries.find((row) => row.deliveryId === id) ?? null);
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
    setAssignReason('');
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

    const result = await assignCourierToDelivery(delivery.id, courier.id, assignReason.trim() || undefined);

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

  const openCancelModal = () => {
    setCancelError(null);
    setCancelReason('');
    setCancelModalVisible(true);
  };

  const handleCancel = async () => {
    if (!delivery || cancelling) return;
    if (!cancelReason.trim()) {
      setCancelError('A cancellation reason is required.');
      return;
    }
    setCancelling(true);
    setCancelError(null);

    const result = await cancelDelivery(delivery.id, cancelReason.trim());

    setCancelling(false);

    if (result.errorCode) {
      setCancelError(cancelErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to cancel delivery:', result.error);
      setCancelError(GENERIC_CANCEL_ERROR);
      return;
    }

    setCancelModalVisible(false);
    await load();
  };

  const handleResolveException = async (exception: ExceptionRecord) => {
    if (resolvingExceptionId) return;
    setResolvingExceptionId(exception.id);
    setResolveError(null);

    const result = await resolveException(exception.id, resumeStatusFor(exception));

    setResolvingExceptionId(null);

    if (result.errorCode) {
      setResolveError(resolveErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to resolve exception:', result.error);
      setResolveError(GENERIC_RESOLVE_ERROR);
      return;
    }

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
          <View style={styles.headerPills}>
            {slaRow ? <Pill label={slaStatusLabel[slaRow.slaStatus]} tone={slaStatusTone[slaRow.slaStatus]} /> : null}
            <Pill label={deliveryStatusLabel[delivery.status]} tone={deliveryStatusTone[delivery.status]} />
          </View>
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
        style={styles.scroll}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.md }]}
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

        {delivery.status !== 'delivered' && delivery.status !== 'cancelled' ? (
          <AppButton
            label="Cancel Delivery"
            variant="outline"
            style={styles.cancelButton}
            onPress={openCancelModal}
          />
        ) : null}

        {delivery.status === 'cancelled' && delivery.cancellation_reason ? (
          <AppCard variant="outline" style={styles.section}>
            <AppText variant="label">CANCELLATION REASON</AppText>
            <AppText variant="body">{delivery.cancellation_reason}</AppText>
          </AppCard>
        ) : null}

        {exceptions.length > 0 ? (
          <View style={styles.section}>
            <AppText variant="title" style={styles.sectionTitle}>
              Exceptions
            </AppText>
            {resolveError ? (
              <AppCard variant="outline" style={styles.noticeCard}>
                <AppText style={styles.errorText}>{resolveError}</AppText>
              </AppCard>
            ) : null}
            {exceptions.map((exception) => (
              <AppCard key={exception.id} variant="panel" style={styles.exceptionCard}>
                <View style={styles.exceptionHeaderRow}>
                  <Pill
                    label={exceptionTypeLabel[exception.exception_type]}
                    tone={exception.resolved ? 'muted' : 'danger'}
                  />
                  <AppText variant="caption">
                    {exception.resolved ? 'Resolved' : 'Open'} · {new Date(exception.created_at).toLocaleString()}
                  </AppText>
                </View>
                <AppText variant="body">{exception.description}</AppText>
                {!exception.resolved ? (
                  <AppButton
                    label="Resolve & Resume"
                    variant="outline"
                    style={styles.assignButton}
                    loading={resolvingExceptionId === exception.id}
                    onPress={() => handleResolveException(exception)}
                  />
                ) : null}
              </AppCard>
            ))}
          </View>
        ) : null}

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

        <TrackingLinkManager deliveryId={delivery.id} />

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
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom + spacing.xl }]}>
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

            <AppText variant="label" nativeID="assignReasonLabel">
              {courierName ? 'REASON FOR REASSIGNMENT (OPTIONAL)' : 'REASON (OPTIONAL)'}
            </AppText>
            <TextInput
              value={assignReason}
              onChangeText={setAssignReason}
              placeholder={courierName ? 'Why is this delivery being reassigned?' : 'Add a note for this assignment'}
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.reasonInput]}
              accessibilityLabel="Assignment reason (optional)"
              accessibilityLabelledBy="assignReasonLabel"
            />

            {couriersLoading ? (
              <ActivityIndicator color={colors.maroon} style={styles.loading} />
            ) : couriers.length === 0 ? (
              <AppText variant="bodyMuted">No active couriers available.</AppText>
            ) : (
              <ScrollView style={styles.courierListScroll} showsVerticalScrollIndicator={false}>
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
                    <View style={styles.courierRowRight}>
                      <Pill
                        label={courierAvailabilityLabel[courier.availability_status]}
                        tone={courierAvailabilityTone[courier.availability_status]}
                      />
                      {assigning ? (
                        <ActivityIndicator color={colors.maroon} />
                      ) : (
                        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                      )}
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      <Modal
        visible={cancelModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setCancelModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom + spacing.xl }]}>
            <View style={styles.modalHeader}>
              <AppText variant="title">Cancel Delivery</AppText>
              <Ionicons
                name="close"
                size={22}
                color={colors.textSecondary}
                onPress={() => setCancelModalVisible(false)}
              />
            </View>

            {cancelError ? (
              <AppCard variant="outline" style={styles.noticeCard}>
                <AppText style={styles.errorText}>{cancelError}</AppText>
              </AppCard>
            ) : null}

            <AppText variant="bodyMuted" style={styles.noticeCard}>
              This cancels the delivery permanently. The facility and courier will be notified. This cannot be
              undone.
            </AppText>

            <AppText variant="label" nativeID="cancelReasonLabel">
              CANCELLATION REASON (REQUIRED)
            </AppText>
            <TextInput
              value={cancelReason}
              onChangeText={setCancelReason}
              placeholder="Why is this delivery being cancelled?"
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.reasonInput, styles.textArea]}
              multiline
              accessibilityLabel="Cancellation reason"
              accessibilityLabelledBy="cancelReasonLabel"
            />

            <AppButton
              label="Confirm Cancellation"
              variant="outline"
              style={styles.cancelButton}
              loading={cancelling}
              onPress={handleCancel}
            />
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
  scroll: {
    flex: 1,
  },
  scrollContent: {
    // paddingBottom is set inline above (insets.bottom + spacing.md).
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
  courierListScroll: {
    // flex: 1 is the fix: within modalSheet's maxHeight-capped column layout,
    // this makes the list claim the remaining space after the header/error/
    // reason-input siblings above it, so it actually becomes a bounded,
    // internally-scrolling region instead of trying to size to all of its
    // own content (which could exceed the sheet's cap and render
    // unscrollably clipped). Per-row spacing already comes from
    // courierRow's own marginBottom below — `gap` here was never applied to
    // a ScrollView's children via its outer `style` prop in the first
    // place, so removing it changes nothing visually.
    flex: 1,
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
  courierRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  headerPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  cancelButton: {
    borderColor: colors.danger,
    marginBottom: spacing.xl,
  },
  exceptionCard: {
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  exceptionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  input: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    color: colors.textPrimary,
    fontSize: 15,
  },
  reasonInput: {
    marginBottom: spacing.lg,
  },
  textArea: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
});
