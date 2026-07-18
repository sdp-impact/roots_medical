import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  AppButton,
  AppCard,
  AppScreen,
  AppText,
  Banner,
  ConfirmModal,
  ExceptionReportModal,
  Pill,
  ProofChecklist,
  PhotoCaptureCard,
  ScreenHeader,
  SignatureCaptureModal,
} from '@/components';
import { useConnectionWarning } from '@/hooks/useConnectionWarning';
import {
  CourierDelivery,
  CourierDeliveryTransitionErrorCode,
  DeliveryProofFile,
  DeliveryProofStatus,
  SignatureQualityMetrics,
  VerifyDeliveryErrorCode,
  createProofUpload,
  fetchCourierDeliveryDetail,
  fetchDeliveryProofFiles,
  fetchDeliveryProofStatus,
  finalizeProofUpload,
  isAllowedProofFileSize,
  updateCourierDeliveryStatus,
  verifyProofAndMarkDelivered,
} from '@/lib/courierQueries';
import { computeImageHash } from '@/lib/proofMetadata';
import { uploadProofFile } from '@/lib/proofStorage';
import { withDetail } from '@/lib/errorDetail';
import { decode as decodeBase64 } from 'base64-arraybuffer';
import {
  courierNextAction,
  deliveryItemTypeLabel,
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
} from '@/lib/deliveryDisplay';
import { subscribeToDeliveryEvents } from '@/lib/realtime';
import { colors, radius, spacing } from '@/theme';

// Bounds how stale this screen can be if the delivery is reassigned away
// while it's open — see the platform-limitation note on
// subscribeToCourierDeliveries() in src/lib/realtime.ts (the same gap
// applies to a single delivery's visibility, not just the list).
const RECONCILE_INTERVAL_MS = 45000;

const GENERIC_LOAD_ERROR = "We couldn't load your deliveries. Please try again.";
const GENERIC_UPDATE_ERROR = "We couldn't update this delivery. Please try again.";
const NOT_AVAILABLE_ERROR = 'This delivery is no longer available to your account.';
const PROOF_INCOMPLETE_ERROR =
  'Proof of delivery is incomplete. Add the required photo and signature before completing this delivery.';
const SIGNATURE_SAVE_ERROR = "We couldn't save the signature. Please try again.";
const PHOTO_UPLOAD_ERROR = "We couldn't upload the delivery photo. Check your connection and try again.";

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

function verifyErrorMessage(code: VerifyDeliveryErrorCode): string {
  switch (code) {
    case 'DELIVERY_NOT_FOUND':
    case 'NOT_A_COURIER':
      return NOT_AVAILABLE_ERROR;
    case 'DELIVERY_LOCKED':
      return 'This delivery has already been completed or cancelled.';
    case 'INVALID_DELIVERY_STATUS':
      return "This delivery's status changed. Please refresh and try again.";
    case 'PHOTO_REQUIRED':
    case 'SIGNATURE_REQUIRED':
      return PROOF_INCOMPLETE_ERROR;
    case 'COURIER_CONFIRMATION_REQUIRED':
      return 'Please confirm the delivery before completing it.';
    case 'PROOF_INTEGRITY_FAILED':
      return "We couldn't verify your uploaded proof. Please retake the photo and signature, then try again.";
    default:
      return "We couldn't verify this delivery. Your proof has not been marked complete. Please try again.";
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
  const insets = useSafeAreaInsets();

  const [delivery, setDelivery] = useState<CourierDelivery | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notAvailable, setNotAvailable] = useState(false);

  const [confirmVisible, setConfirmVisible] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Proof of delivery (only ever populated while status === 'en_route_to_dropoff').
  const [proofStatus, setProofStatus] = useState<DeliveryProofStatus | null>(null);
  const [proofPhotos, setProofPhotos] = useState<DeliveryProofFile[]>([]);
  const [proofSignature, setProofSignature] = useState<DeliveryProofFile | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [recipientNameInput, setRecipientNameInput] = useState('');
  const [deliveryNotesInput, setDeliveryNotesInput] = useState('');

  const [signatureModalVisible, setSignatureModalVisible] = useState(false);
  const [savingSignature, setSavingSignature] = useState(false);
  const [signatureError, setSignatureError] = useState<string | null>(null);

  const [verifyModalVisible, setVerifyModalVisible] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [exceptionModalVisible, setExceptionModalVisible] = useState(false);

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

    if (result.delivery?.status === 'en_route_to_dropoff') {
      const [statusResult, filesResult] = await Promise.all([
        fetchDeliveryProofStatus(deliveryId),
        fetchDeliveryProofFiles(deliveryId),
      ]);
      if (isMountedRef.current) {
        setProofStatus(statusResult.status);
        setProofPhotos(filesResult.photos);
        setProofSignature(filesResult.signature);
      }
    } else if (isMountedRef.current) {
      setProofStatus(null);
      setProofPhotos([]);
      setProofSignature(null);
    }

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
  const isProofStage = delivery?.status === 'en_route_to_dropoff';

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
    if (result.delivery) setDelivery(result.delivery);
  };

  const handlePhotoAdded = (photo: DeliveryProofFile) => {
    setProofPhotos((prev) => [...prev, photo]);
    setProofStatus((prev) =>
      prev
        ? {
            ...prev,
            photoCount: prev.photoCount + 1,
            canMarkDelivered: prev.photoCount + 1 >= 1 && prev.hasSignature,
          }
        : prev
    );
  };

  const handlePhotoRemoved = (proofId: string) => {
    setProofPhotos((prev) => prev.filter((photo) => photo.id !== proofId));
    setProofStatus((prev) =>
      prev
        ? {
            ...prev,
            photoCount: Math.max(0, prev.photoCount - 1),
            canMarkDelivered: prev.photoCount - 1 >= 1 && prev.hasSignature,
          }
        : prev
    );
  };

  const handleSaveSignature = async (dataUri: string, metrics: SignatureQualityMetrics) => {
    if (!delivery || savingSignature) return;
    setSavingSignature(true);
    setSignatureError(null);

    try {
      // dataUri is `data:image/png;base64,<payload>`. Decoded directly to an
      // ArrayBuffer rather than via fetch(dataUri).blob() — the same class
      // of unreliable-on-Android behavior that broke photo uploads (see
      // src/lib/localFile.ts) also applies here, since it's the same RN
      // fetch/Blob machinery regardless of URI scheme.
      const base64 = dataUri.split(',')[1] ?? '';
      const arrayBuffer = decodeBase64(base64);

      if (!isAllowedProofFileSize(arrayBuffer.byteLength)) {
        setSavingSignature(false);
        setSignatureError(SIGNATURE_SAVE_ERROR);
        return;
      }

      const imageHash = await computeImageHash(base64);

      const uploadIntent = await createProofUpload(delivery.id, 'signature', 'image/png', arrayBuffer.byteLength);
      if (uploadIntent.errorCode || !uploadIntent.storagePath) {
        const reason = uploadIntent.errorCode ?? uploadIntent.error ?? 'no storagePath returned';
        console.warn('Failed to authorize signature upload:', reason);
        setSavingSignature(false);
        setSignatureError(withDetail(SIGNATURE_SAVE_ERROR, reason));
        return;
      }

      const uploadResult = await uploadProofFile(uploadIntent.storagePath, arrayBuffer, 'image/png');
      if (uploadResult.error) {
        console.warn('Failed to upload signature to storage:', uploadResult.error);
        setSavingSignature(false);
        setSignatureError(withDetail(SIGNATURE_SAVE_ERROR, uploadResult.error));
        return;
      }

      const finalizeResult = await finalizeProofUpload(
        delivery.id,
        'signature',
        uploadIntent.storagePath,
        'image/png',
        arrayBuffer.byteLength,
        { imageHash: imageHash ?? undefined },
        {
          strokeCount: metrics.strokeCount,
          pathLength: metrics.pathLength,
          bboxWidth: metrics.bboxWidth,
          bboxHeight: metrics.bboxHeight,
        }
      );

      setSavingSignature(false);

      if (finalizeResult.errorCode === 'SIGNATURE_TOO_SMALL') {
        setSignatureError('Please have the recipient provide a fuller signature before saving.');
        return;
      }

      if (finalizeResult.errorCode || !finalizeResult.proof) {
        const reason = finalizeResult.errorCode ?? finalizeResult.error ?? 'no proof returned';
        console.warn('Failed to finalize signature upload:', reason);
        setSignatureError(withDetail(SIGNATURE_SAVE_ERROR, reason));
        return;
      }

      setProofSignature(finalizeResult.proof);
      setProofStatus((prev) =>
        prev ? { ...prev, hasSignature: true, canMarkDelivered: prev.photoCount >= 1 } : prev
      );
      setSignatureModalVisible(false);
    } catch (err) {
      console.warn('Unexpected error saving signature:', err);
      setSavingSignature(false);
      setSignatureError(withDetail(SIGNATURE_SAVE_ERROR, err));
    }
  };

  const handleVerifyAndDeliver = async () => {
    if (!delivery || verifying) return;
    setVerifying(true);
    setVerifyError(null);

    const result = await verifyProofAndMarkDelivered(
      delivery.id,
      confirmChecked,
      recipientNameInput.trim() || null,
      deliveryNotesInput.trim() || null
    );

    setVerifying(false);

    if (result.errorCode) {
      setVerifyError(verifyErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to verify proof and mark delivered:', result.error);
      setVerifyError("We couldn't verify this delivery. Your proof has not been marked complete. Please try again.");
      return;
    }

    setVerifyModalVisible(false);
    // The Jobs list and the Profile sign-out precheck each refresh
    // independently on their own next focus, so they can't drift from this.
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

      {/* KeyboardAvoidingView here is deliberate, not default-everywhere: the
          recipient-name/notes TextInputs below sit directly above the
          "Verify & Mark Delivered" button that completes the delivery — a
          strongly demonstrable case, not a speculative one. iOS has no
          OS-level input-resize behavior (unlike Android's
          windowSoftInputMode="adjustResize"), so only iOS needs the
          "padding" behavior here; Android is left alone to avoid double-
          adjusting a screen the OS already resizes. */}
      <KeyboardAvoidingView
        style={styles.keyboardAvoiding}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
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
          <AppText variant="caption">{deliveryItemTypeLabel[delivery.itemType]}</AppText>
        </View>

        {delivery.status !== 'delivered' && delivery.status !== 'cancelled' && delivery.status !== 'exception' ? (
          <AppButton
            label="Report Exception"
            variant="outline"
            style={styles.exceptionButton}
            onPress={() => setExceptionModalVisible(true)}
          />
        ) : null}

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

        {isProofStage ? (
          <View style={styles.section}>
            <AppText variant="title" style={styles.sectionTitle}>
              Proof of Delivery
            </AppText>

            <AppCard variant="panel" style={styles.proofCard}>
              <ProofChecklist
                photoComplete={(proofStatus?.photoCount ?? 0) >= 1}
                signatureComplete={proofStatus?.hasSignature ?? false}
                confirmationComplete={confirmChecked}
              />
            </AppCard>

            <View style={styles.proofCard}>
              <PhotoCaptureCard
                deliveryId={delivery.id}
                photos={proofPhotos}
                onPhotoAdded={handlePhotoAdded}
                onPhotoRemoved={handlePhotoRemoved}
              />
            </View>

            <AppCard variant="panel" style={styles.proofCard}>
              <AppText variant="label">RECIPIENT SIGNATURE</AppText>
              <AppText variant="bodyMuted">
                {proofSignature
                  ? 'Signature captured.'
                  : 'Ask the recipient to sign to confirm receipt of the delivery.'}
              </AppText>
              <AppButton
                label={proofSignature ? 'Replace Signature' : 'Capture Signature'}
                variant="outline"
                onPress={() => {
                  setSignatureError(null);
                  setSignatureModalVisible(true);
                }}
              />
            </AppCard>

            <AppCard variant="panel" style={styles.proofCard}>
              <AppText variant="label" nativeID="recipientNameLabel">
                RECIPIENT NAME (OPTIONAL)
              </AppText>
              <TextInput
                value={recipientNameInput}
                onChangeText={setRecipientNameInput}
                placeholder="Who received the delivery"
                placeholderTextColor={colors.textMuted}
                style={styles.input}
                accessibilityLabel="Recipient name (optional)"
                accessibilityLabelledBy="recipientNameLabel"
              />
              <AppText variant="label" nativeID="deliveryNotesLabel">
                DELIVERY NOTES (OPTIONAL)
              </AppText>
              <TextInput
                value={deliveryNotesInput}
                onChangeText={setDeliveryNotesInput}
                placeholder="Anything notable about this delivery"
                placeholderTextColor={colors.textMuted}
                style={[styles.input, styles.textArea]}
                multiline
                accessibilityLabel="Delivery notes (optional)"
                accessibilityLabelledBy="deliveryNotesLabel"
              />
            </AppCard>

            <Pressable
              onPress={() => setConfirmChecked((checked) => !checked)}
              style={styles.confirmRow}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: confirmChecked }}
              accessibilityLabel="I confirm that this delivery was completed at the correct location and according to the delivery instructions."
            >
              <Ionicons
                name={confirmChecked ? 'checkbox' : 'square-outline'}
                size={22}
                color={confirmChecked ? colors.maroon : colors.textMuted}
              />
              <AppText variant="body" style={styles.confirmText}>
                I confirm that this delivery was completed at the correct location and according to the delivery
                instructions.
              </AppText>
            </Pressable>

            <AppButton
              label="Verify & Mark Delivered"
              size="lg"
              fullWidth
              disabled={!proofStatus?.canMarkDelivered || !confirmChecked}
              style={styles.actionButton}
              accessibilityHint={
                !proofStatus?.canMarkDelivered || !confirmChecked
                  ? 'Add the required photo, signature, and confirmation before this is available.'
                  : undefined
              }
              onPress={() => {
                setVerifyError(null);
                setVerifyModalVisible(true);
              }}
            />
          </View>
        ) : action ? (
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
      </KeyboardAvoidingView>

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

      <SignatureCaptureModal
        visible={signatureModalVisible}
        onCancel={() => setSignatureModalVisible(false)}
        onSave={handleSaveSignature}
        saving={savingSignature}
        error={signatureError}
      />

      <ConfirmModal
        visible={verifyModalVisible}
        title="Confirm delivery"
        message="Confirm that the proof is correct and this delivery has been successfully completed. This action cannot be undone by the courier."
        primaryLabel="Verify & Mark Delivered"
        primaryLoading={verifying}
        onPrimary={handleVerifyAndDeliver}
        secondaryLabel="Cancel"
        onSecondary={verifying ? undefined : () => setVerifyModalVisible(false)}
        error={verifyError}
      />

      <ExceptionReportModal
        visible={exceptionModalVisible}
        deliveryId={delivery.id}
        onClose={() => setExceptionModalVisible(false)}
        onReported={() => {
          setExceptionModalVisible(false);
          load();
        }}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  loading: {
    marginTop: spacing['2xl'],
  },
  keyboardAvoiding: {
    flex: 1,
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
  exceptionButton: {
    borderColor: colors.danger,
    marginBottom: spacing.lg,
  },
  section: {
    marginBottom: spacing.lg,
    gap: spacing.xs,
  },
  sectionTitle: {
    marginBottom: spacing.sm,
  },
  proofCard: {
    marginBottom: spacing.md,
    gap: spacing.sm,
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
  textArea: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  confirmRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  confirmText: {
    flex: 1,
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
