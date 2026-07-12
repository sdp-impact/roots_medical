import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';

import { colors, radius, spacing } from '@/theme';
import {
  DeliveryProofFile,
  MAX_DELIVERY_PHOTOS,
  createProofUpload,
  finalizeProofUpload,
  isAllowedProofFileSize,
  removeProofPhoto,
} from '@/lib/courierQueries';
import { getSignedProofUrl, uploadProofFile } from '@/lib/proofStorage';
import { computeImageHash } from '@/lib/proofMetadata';
import { readLocalFile } from '@/lib/localFile';
import { withDetail } from '@/lib/errorDetail';
import { UploadQueueTask, useUploadQueue } from '@/lib/proofUploadQueue';
import { AppButton } from './AppButton';
import { AppCard } from './AppCard';
import { AppText } from './AppText';

const GENERIC_UPLOAD_ERROR = "We couldn't upload the delivery photo. Check your connection and try again.";
const TARGET_LONG_EDGE = 2048;
const JPEG_QUALITY = 0.85;

interface PhotoCaptureCardProps {
  deliveryId: string;
  photos: DeliveryProofFile[];
  onPhotoAdded: (photo: DeliveryProofFile) => void;
  onPhotoRemoved: (proofId: string) => void;
  disabled?: boolean;
}

interface ProcessedPhoto {
  uri: string;
  mimeType: string;
  width: number;
  height: number;
}

// Resizes so the image's long edge is ~2048px (preserving aspect ratio;
// never upscales a smaller source), re-encodes as JPEG at ~85% quality.
// manipulateAsync always decodes/re-encodes even with an empty actions
// list, which as a side effect normalizes EXIF orientation and strips most
// EXIF metadata (including GPS, if present) — see docs/SECURITY_GUIDE.md.
async function processPhoto(uri: string, sourceWidth: number, sourceHeight: number): Promise<ProcessedPhoto> {
  const longEdge = Math.max(sourceWidth, sourceHeight);
  const isLandscape = sourceWidth >= sourceHeight;
  const actions =
    longEdge > TARGET_LONG_EDGE
      ? [isLandscape ? { resize: { width: TARGET_LONG_EDGE } } : { resize: { height: TARGET_LONG_EDGE } }]
      : [];

  const result = await ImageManipulator.manipulateAsync(uri, actions, {
    compress: JPEG_QUALITY,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  return { uri: result.uri, mimeType: 'image/jpeg', width: result.width, height: result.height };
}

function queueStatusLabel(status: UploadQueueTask<DeliveryProofFile>['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'uploading':
      return 'Uploading…';
    case 'retrying':
      return 'Retrying…';
    case 'failed':
      return 'Failed';
    default:
      return '';
  }
}

function ProofThumbnail({
  photo,
  index,
  total,
  removable,
  onRemove,
  removing,
}: {
  photo: DeliveryProofFile;
  index: number;
  total: number;
  removable: boolean;
  onRemove: () => void;
  removing: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSignedProofUrl(photo.storagePath).then((result) => {
      if (cancelled) return;
      if (result.url) setUrl(result.url);
      else setError(true);
    });
    return () => {
      cancelled = true;
    };
  }, [photo.storagePath]);

  return (
    <View style={styles.thumbnail}>
      {url ? (
        <Image
          source={{ uri: url }}
          style={styles.thumbnailImage}
          accessibilityLabel={`Delivery photo ${index + 1} of ${total}`}
        />
      ) : error ? (
        <Ionicons name="alert-circle-outline" size={20} color={colors.textMuted} />
      ) : (
        <ActivityIndicator size="small" color={colors.maroon} />
      )}
      {removable ? (
        <Pressable
          onPress={onRemove}
          disabled={removing}
          style={styles.removeBadge}
          accessibilityRole="button"
          accessibilityLabel={`Remove delivery photo ${index + 1} of ${total}`}
          hitSlop={8}
        >
          {removing ? (
            <ActivityIndicator size="small" color={colors.white} />
          ) : (
            <Ionicons name="close" size={14} color={colors.white} />
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

function QueuedThumbnail({
  task,
  onCancel,
  onRetry,
}: {
  task: UploadQueueTask<DeliveryProofFile>;
  onCancel: () => void;
  onRetry: () => void;
}) {
  return (
    <View style={styles.queuedThumbnail}>
      <View style={styles.queuedThumbnailInner}>
        {task.status === 'failed' ? (
          <Ionicons name="alert-circle-outline" size={20} color={colors.danger} />
        ) : (
          <ActivityIndicator size="small" color={colors.maroon} />
        )}
        <AppText variant="caption" style={styles.queuedStatusText}>
          {queueStatusLabel(task.status)}
        </AppText>
      </View>
      {task.status === 'queued' || task.status === 'retrying' ? (
        <Pressable
          onPress={onCancel}
          style={styles.removeBadge}
          accessibilityRole="button"
          accessibilityLabel="Cancel this photo upload"
          hitSlop={8}
        >
          <Ionicons name="close" size={14} color={colors.white} />
        </Pressable>
      ) : null}
      {task.status === 'failed' ? (
        <Pressable
          onPress={onRetry}
          style={styles.retryBadge}
          accessibilityRole="button"
          accessibilityLabel="Retry this photo upload"
          hitSlop={8}
        >
          <Ionicons name="refresh" size={14} color={colors.white} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function PhotoCaptureCard({ deliveryId, photos, onPhotoAdded, onPhotoRemoved, disabled }: PhotoCaptureCardProps) {
  const [pending, setPending] = useState<ProcessedPhoto | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const queue = useUploadQueue<DeliveryProofFile>();
  const reportedTaskIds = useRef<Set<string>>(new Set());

  // Bubbles a queue task's server-confirmed result up to the parent's
  // `photos` state exactly once, when it transitions to 'completed'.
  useEffect(() => {
    for (const task of queue.tasks) {
      if (task.status === 'completed' && task.result && !reportedTaskIds.current.has(task.taskId)) {
        reportedTaskIds.current.add(task.taskId);
        onPhotoAdded(task.result);
        queue.dismiss(task.taskId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.tasks]);

  const activeTaskCount = queue.tasks.filter((task) => task.status !== 'failed').length;
  const totalCount = photos.length + activeTaskCount;
  const atLimit = totalCount >= MAX_DELIVERY_PHOTOS;

  // Surfaces the most recent queue-task failure/retry reason on-screen —
  // not just in the console, which may not be reachable when testing on a
  // physical device via Expo Go without an attached terminal.
  const latestQueueError = [...queue.tasks].reverse().find((task) => task.error)?.error ?? null;

  const handleCapture = async (source: 'camera' | 'library') => {
    if (disabled || capturing || atLimit) return;
    setError(null);
    setCapturing(true);

    try {
      const permission =
        source === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();

      if (!permission.granted) {
        setError(
          source === 'camera'
            ? 'Camera access is required to take a delivery photo. Enable it in your device settings.'
            : 'Photo library access is required to choose a delivery photo. Enable it in your device settings.'
        );
        setCapturing(false);
        return;
      }

      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync({ quality: 0.8, allowsEditing: false })
          : await ImagePicker.launchImageLibraryAsync({ quality: 0.8, allowsEditing: false });

      if (result.canceled || result.assets.length === 0) {
        setCapturing(false);
        return;
      }

      const asset = result.assets[0];
      const processed = await processPhoto(asset.uri, asset.width || 1, asset.height || 1);
      setCapturing(false);
      setPending(processed);
    } catch {
      setCapturing(false);
      setError(GENERIC_UPLOAD_ERROR);
    }
  };

  const handleRetake = () => {
    setPending(null);
    setError(null);
  };

  const handleUse = async () => {
    if (!pending) return;
    const photoToUpload = pending;
    setPending(null);

    let fileContents: Awaited<ReturnType<typeof readLocalFile>>;
    try {
      fileContents = await readLocalFile(photoToUpload.uri);
    } catch (err) {
      console.warn('Failed to read captured photo before upload:', err);
      setError(withDetail(GENERIC_UPLOAD_ERROR, err));
      return;
    }

    if (!isAllowedProofFileSize(fileContents.byteLength)) {
      setError('That photo is too large. Please try again — it will be automatically resized.');
      return;
    }

    const imageHash = await computeImageHash(fileContents.base64);

    queue.enqueue(imageHash ?? photoToUpload.uri, async () => {
      const uploadIntent = await createProofUpload(
        deliveryId,
        'photo',
        photoToUpload.mimeType,
        fileContents.byteLength
      );
      if (uploadIntent.errorCode || !uploadIntent.storagePath) {
        const reason = uploadIntent.errorCode ?? uploadIntent.error ?? 'no storagePath returned';
        console.warn('Failed to authorize photo upload:', reason);
        return { error: withDetail(GENERIC_UPLOAD_ERROR, reason) };
      }

      const uploadResult = await uploadProofFile(
        uploadIntent.storagePath,
        fileContents.arrayBuffer,
        photoToUpload.mimeType
      );
      if (uploadResult.error) {
        console.warn('Failed to upload photo to storage:', uploadResult.error);
        return { error: withDetail(GENERIC_UPLOAD_ERROR, uploadResult.error) };
      }

      const finalizeResult = await finalizeProofUpload(
        deliveryId,
        'photo',
        uploadIntent.storagePath,
        photoToUpload.mimeType,
        fileContents.byteLength,
        { width: photoToUpload.width, height: photoToUpload.height, imageHash: imageHash ?? undefined }
      );

      if (finalizeResult.errorCode === 'PHOTO_LIMIT_REACHED') {
        return { error: `You can attach up to ${MAX_DELIVERY_PHOTOS} photos per delivery.` };
      }
      if (finalizeResult.errorCode || !finalizeResult.proof) {
        const reason = finalizeResult.errorCode ?? finalizeResult.error ?? 'no proof returned';
        console.warn('Failed to finalize photo upload:', reason);
        return { error: withDetail(GENERIC_UPLOAD_ERROR, reason) };
      }

      return { result: finalizeResult.proof };
    });
  };

  const handleRemove = async (photoId: string) => {
    if (removingId) return;
    setRemovingId(photoId);
    setError(null);

    const result = await removeProofPhoto(deliveryId, photoId);

    setRemovingId(null);

    if (!result.success) {
      setError("We couldn't remove that photo. Please try again.");
      return;
    }

    onPhotoRemoved(photoId);
  };

  return (
    <AppCard variant="panel" style={styles.card}>
      <AppText variant="label">DELIVERY PHOTOS</AppText>
      <AppText variant="bodyMuted">
        Take clear photos showing where the delivery was completed. Avoid capturing unrelated personal
        information. You can attach up to {MAX_DELIVERY_PHOTOS}.
      </AppText>

      {error || latestQueueError ? (
        <AppText style={styles.errorText} accessibilityLiveRegion="polite">
          {error ?? latestQueueError}
        </AppText>
      ) : null}

      {photos.length > 0 || queue.tasks.length > 0 ? (
        <View style={styles.thumbnailRow}>
          {photos.map((photo, index) => (
            <ProofThumbnail
              key={photo.id}
              photo={photo}
              index={index}
              total={photos.length}
              removable={!disabled}
              removing={removingId === photo.id}
              onRemove={() => handleRemove(photo.id)}
            />
          ))}
          {queue.tasks.map((task) => (
            <QueuedThumbnail
              key={task.taskId}
              task={task}
              onCancel={() => queue.cancel(task.taskId)}
              onRetry={() => queue.retry(task.taskId)}
            />
          ))}
        </View>
      ) : null}

      {pending ? (
        <View style={styles.previewBlock}>
          <Image source={{ uri: pending.uri }} style={styles.preview} accessibilityLabel="Photo preview" />
          <View style={styles.previewActions}>
            <AppButton label="Retake" variant="outline" onPress={handleRetake} />
            <AppButton label="Use Photo" onPress={handleUse} style={styles.useButton} />
          </View>
        </View>
      ) : atLimit ? (
        <AppText variant="caption">Photo limit reached ({MAX_DELIVERY_PHOTOS}/{MAX_DELIVERY_PHOTOS}).</AppText>
      ) : (
        <View style={styles.captureActions}>
          <AppButton
            label="Take Photo"
            variant="outline"
            loading={capturing}
            disabled={disabled || capturing}
            onPress={() => handleCapture('camera')}
            accessibilityHint="Opens your camera to take a new delivery photo"
          />
          <Pressable
            onPress={() => handleCapture('library')}
            disabled={disabled || capturing}
            accessibilityRole="button"
            accessibilityLabel="Choose photo from gallery"
            accessibilityHint="Opens your photo library to choose an existing photo"
          >
            <AppText variant="label" style={styles.galleryLink}>
              CHOOSE FROM GALLERY
            </AppText>
          </Pressable>
        </View>
      )}
    </AppCard>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  thumbnailRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  thumbnail: {
    width: 72,
    height: 72,
    borderRadius: radius.md,
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.divider,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbnailImage: {
    width: '100%',
    height: '100%',
  },
  removeBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(11, 21, 28, 0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBadge: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.maroon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queuedThumbnail: {
    width: 72,
    height: 72,
    borderRadius: radius.md,
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.divider,
    overflow: 'hidden',
  },
  queuedThumbnailInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  queuedStatusText: {
    fontSize: 10,
  },
  previewBlock: {
    gap: spacing.sm,
  },
  preview: {
    width: '100%',
    height: 200,
    borderRadius: radius.md,
    backgroundColor: colors.panelAlt,
  },
  previewActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  useButton: {
    flex: 1,
  },
  captureActions: {
    gap: spacing.sm,
    alignItems: 'flex-start',
  },
  galleryLink: {
    color: colors.info,
    paddingVertical: spacing.xs,
  },
});
