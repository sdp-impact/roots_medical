import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing } from '@/theme';
import { supabase } from '@/lib/supabase';
import { getSignedProofUrl } from '@/lib/proofStorage';
import { ProofFile } from '@/types/db';
import { AppButton } from './AppButton';
import { AppCard } from './AppCard';
import { AppText } from './AppText';
import { Pill } from './Pill';

const GENERIC_LOAD_ERROR = "We couldn't load the proof of delivery. Please try again.";

interface ProofReviewSectionProps {
  deliveryId: string;
  courierConfirmed: boolean;
  recipientName: string | null;
  deliveryNotes: string | null;
  proofVerifiedAt: string | null;
  // Only admin currently has a resolvable courier display name available
  // without an extra RLS-blocked profiles lookup — facility RLS can't read
  // another user's profile row. Omitted entirely (not shown) for facility.
  proofVerifiedByName?: string | null;
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatProofMeta(photo: ProofFile): string | null {
  const parts: string[] = [];
  if (photo.width && photo.height) parts.push(`${photo.width}×${photo.height}`);
  const size = formatFileSize(photo.file_size_bytes);
  if (size) parts.push(size);
  if (photo.mime_type) parts.push(photo.mime_type.replace('image/', '').toUpperCase());
  return parts.length > 0 ? parts.join(' · ') : null;
}

// Signed URLs expire (5 minutes, cached in proofStorage.ts) — this fetches
// its own on mount rather than accepting one as a prop, so it works
// correctly no matter how long the parent screen has been open.
function SignedProofImage({
  storagePath,
  label,
  onPress,
  size = 96,
}: {
  storagePath: string;
  label: string;
  onPress?: () => void;
  size?: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  const load = useCallback(async () => {
    setExpired(false);
    setUrl(null);
    const result = await getSignedProofUrl(storagePath);
    if (result.url) setUrl(result.url);
    else setExpired(true);
  }, [storagePath]);

  useEffect(() => {
    load();
  }, [load]);

  const content = url ? (
    <Image source={{ uri: url }} style={styles.image} accessibilityLabel={label} />
  ) : expired ? (
    <Pressable
      style={styles.imagePlaceholder}
      onPress={load}
      accessibilityRole="button"
      accessibilityLabel={`${label} — link expired, tap to reload`}
    >
      <Ionicons name="refresh-outline" size={18} color={colors.textMuted} />
      <AppText variant="caption">Link expired</AppText>
    </Pressable>
  ) : (
    <View style={styles.imagePlaceholder}>
      <ActivityIndicator size="small" color={colors.maroon} />
    </View>
  );

  return (
    <View style={[styles.imageWrap, { width: size, height: size }]}>
      {onPress && url ? (
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`View ${label} full size`}>
          {content}
        </Pressable>
      ) : (
        content
      )}
    </View>
  );
}

// Full-screen viewer: tap-to-open zoom (not pinch-gesture zoom — deliberately
// avoids pulling in a new gesture-handling dependency for a review-only
// affordance), plus a Download action that opens the signed URL directly.
// Signed URLs are short-lived (5 minutes) and scoped by the same RLS as
// everything else in this bucket, so opening one directly is safe.
function ProofViewerModal({
  visible,
  storagePath,
  label,
  meta,
  onClose,
}: {
  visible: boolean;
  storagePath: string | null;
  label: string;
  meta: string | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || !storagePath) {
      setUrl(null);
      return;
    }
    getSignedProofUrl(storagePath).then((result) => setUrl(result.url));
  }, [visible, storagePath]);

  const handleDownload = () => {
    if (url) Linking.openURL(url);
  };

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={[styles.viewerBackdrop, { paddingBottom: insets.bottom + spacing.xl }]}>
        <View style={styles.viewerHeader}>
          <AppText variant="subtitle">{label}</AppText>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close full-size view" hitSlop={12}>
            <Ionicons name="close" size={26} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={styles.viewerImageWrap}>
          {url ? (
            <Image source={{ uri: url }} style={styles.viewerImage} resizeMode="contain" accessibilityLabel={label} />
          ) : (
            <ActivityIndicator size="large" color={colors.maroon} />
          )}
        </View>

        {meta ? (
          <AppText variant="caption" style={styles.viewerMeta}>
            {meta}
          </AppText>
        ) : null}

        <AppButton
          label="Download"
          variant="outline"
          onPress={handleDownload}
          disabled={!url}
          style={styles.viewerDownloadButton}
          accessibilityHint="Opens the full-resolution file in your browser, where you can save it"
        />
      </View>
    </Modal>
  );
}

export function ProofReviewSection({
  deliveryId,
  courierConfirmed,
  recipientName,
  deliveryNotes,
  proofVerifiedAt,
  proofVerifiedByName,
}: ProofReviewSectionProps) {
  const [photos, setPhotos] = useState<ProofFile[]>([]);
  const [signature, setSignature] = useState<ProofFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [carouselIndex, setCarouselIndex] = useState(0);
  const [viewer, setViewer] = useState<{ storagePath: string; label: string; meta: string | null } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const { data, error: queryError } = await supabase
      .from('proof_files')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('created_at', { ascending: true });

    setLoading(false);

    if (queryError) {
      console.warn('Failed to load proof files:', queryError.message);
      setError(GENERIC_LOAD_ERROR);
      return;
    }

    const rows = (data ?? []) as ProofFile[];
    setPhotos(rows.filter((row) => row.file_type === 'photo'));
    setSignature(rows.find((row) => row.file_type === 'signature') ?? null);
  }, [deliveryId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">PROOF OF DELIVERY</AppText>
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      </AppCard>
    );
  }

  if (error) {
    return (
      <AppCard variant="outline" style={styles.section}>
        <AppText style={styles.errorText}>{error}</AppText>
        <AppButton label="Try Again" variant="outline" style={styles.retryButton} onPress={load} />
      </AppCard>
    );
  }

  if (photos.length === 0 && !signature) {
    return (
      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">PROOF OF DELIVERY</AppText>
        <AppText variant="bodyMuted">No proof has been submitted for this delivery yet.</AppText>
      </AppCard>
    );
  }

  const earliestCapturedAt = [...photos, ...(signature ? [signature] : [])]
    .map((p) => p.captured_at)
    .sort()[0];

  return (
    <AppCard variant="panel" style={styles.section}>
      <View style={styles.headerRow}>
        <AppText variant="label">PROOF OF DELIVERY</AppText>
        <Pill
          label={courierConfirmed ? 'Confirmed' : 'Unconfirmed'}
          tone={courierConfirmed ? 'success' : 'muted'}
        />
      </View>

      {photos.length > 0 ? (
        <View>
          <AppText variant="caption" style={styles.subLabel}>
            DELIVERY PHOTOS ({photos.length})
          </AppText>
          <ScrollView
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => {
              const index = Math.round(e.nativeEvent.contentOffset.x / (CAROUSEL_ITEM_SIZE + spacing.sm));
              setCarouselIndex(Math.max(0, Math.min(index, photos.length - 1)));
            }}
          >
            <View style={styles.carouselRow}>
              {photos.map((photo, index) => (
                <View key={photo.id} style={styles.carouselItem}>
                  <SignedProofImage
                    storagePath={photo.storage_path}
                    label={`Delivery photo ${index + 1} of ${photos.length}`}
                    size={CAROUSEL_ITEM_SIZE}
                    onPress={() =>
                      setViewer({
                        storagePath: photo.storage_path,
                        label: `Delivery photo ${index + 1} of ${photos.length}`,
                        meta: formatProofMeta(photo),
                      })
                    }
                  />
                  {formatProofMeta(photo) ? (
                    <AppText variant="caption" style={styles.photoMeta}>
                      {formatProofMeta(photo)}
                    </AppText>
                  ) : null}
                </View>
              ))}
            </View>
          </ScrollView>
          {photos.length > 1 ? (
            <AppText variant="caption" style={styles.carouselIndicator}>
              {carouselIndex + 1} / {photos.length}
            </AppText>
          ) : null}
        </View>
      ) : null}

      {signature ? (
        <View>
          <AppText variant="caption" style={styles.subLabel}>
            RECIPIENT SIGNATURE
          </AppText>
          <View style={styles.imageRow}>
            <SignedProofImage
              storagePath={signature.storage_path}
              label="Recipient signature"
              size={96}
              onPress={() =>
                setViewer({
                  storagePath: signature.storage_path,
                  label: 'Recipient signature',
                  meta: formatProofMeta(signature),
                })
              }
            />
          </View>
        </View>
      ) : null}

      {recipientName ? (
        <View>
          <AppText variant="caption" style={styles.subLabel}>
            RECIPIENT NAME
          </AppText>
          <AppText variant="body">{recipientName}</AppText>
        </View>
      ) : null}

      {deliveryNotes ? (
        <View>
          <AppText variant="caption" style={styles.subLabel}>
            DELIVERY NOTES
          </AppText>
          <AppText variant="body">{deliveryNotes}</AppText>
        </View>
      ) : null}

      <View style={styles.timestampBlock}>
        {earliestCapturedAt ? (
          <AppText variant="caption">Captured {formatDateTime(earliestCapturedAt)}</AppText>
        ) : null}
        {proofVerifiedAt ? (
          <AppText variant="caption">Verified {formatDateTime(proofVerifiedAt)}</AppText>
        ) : null}
        {proofVerifiedAt && proofVerifiedByName ? (
          <AppText variant="caption">Verified by {proofVerifiedByName}</AppText>
        ) : null}
      </View>

      <ProofViewerModal
        visible={viewer !== null}
        storagePath={viewer?.storagePath ?? null}
        label={viewer?.label ?? ''}
        meta={viewer?.meta ?? null}
        onClose={() => setViewer(null)}
      />
    </AppCard>
  );
}

const CAROUSEL_ITEM_SIZE = 140;

const styles = StyleSheet.create({
  section: {
    marginBottom: spacing.xl,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  subLabel: {
    marginBottom: spacing.sm,
  },
  carouselRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  carouselItem: {
    width: CAROUSEL_ITEM_SIZE,
    gap: spacing.xs,
  },
  photoMeta: {
    fontSize: 10,
  },
  carouselIndicator: {
    marginTop: spacing.xs,
    textAlign: 'center',
  },
  imageRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  imageWrap: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  imagePlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  timestampBlock: {
    gap: 2,
  },
  loading: {
    marginTop: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  retryButton: {
    marginTop: spacing.sm,
  },
  viewerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(7, 16, 22, 0.92)',
    padding: spacing.xl,
    justifyContent: 'center',
  },
  viewerHeader: {
    position: 'absolute',
    top: spacing.xl,
    left: spacing.xl,
    right: spacing.xl,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  viewerImageWrap: {
    width: '100%',
    height: '70%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerImage: {
    width: '100%',
    height: '100%',
  },
  viewerMeta: {
    textAlign: 'center',
    marginTop: spacing.md,
  },
  viewerDownloadButton: {
    alignSelf: 'center',
    marginTop: spacing.lg,
  },
});
