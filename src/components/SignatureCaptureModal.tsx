import { useRef, useState } from 'react';
import { Modal, PanResponder, StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing } from '@/theme';
import { SignatureQualityMetrics } from '@/lib/courierQueries';
import { computeSignatureMetrics, isSignatureQualityAcceptable } from '@/lib/proofMetadata';
import { AppButton } from './AppButton';
import { AppText } from './AppText';

const SIGNATURE_TOO_SMALL_MESSAGE = 'Please have the recipient provide a fuller signature before saving.';

interface SignatureCaptureModalProps {
  visible: boolean;
  onCancel: () => void;
  onSave: (dataUri: string, metrics: SignatureQualityMetrics) => void;
  saving?: boolean;
  error?: string | null;
}

const STROKE_COLOR = '#0B151C'; // dark ink on the white signature background, independent of app theme
const CANVAS_HEIGHT = 220;

// Custom-built rather than a third-party signature package: react-native-svg
// is the one cross-platform (iOS/Android/web) drawing primitive already
// well-supported in the Expo ecosystem, and toDataURL() is implemented on
// both its native and web builds — see the module comment on why this was
// chosen over a WebView-based signature library, which doesn't reliably
// support Expo's web target.
export function SignatureCaptureModal({ visible, onCancel, onSave, saving, error }: SignatureCaptureModalProps) {
  const insets = useSafeAreaInsets();
  const svgRef = useRef<Svg>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [currentPath, setCurrentPath] = useState('');
  const [qualityError, setQualityError] = useState<string | null>(null);
  const hasDrawn = paths.length > 0 || currentPath.length > 0;

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        const { locationX, locationY } = evt.nativeEvent;
        setCurrentPath(`M${locationX.toFixed(1)},${locationY.toFixed(1)}`);
      },
      onPanResponderMove: (evt) => {
        const { locationX, locationY } = evt.nativeEvent;
        setCurrentPath((prev) => `${prev} L${locationX.toFixed(1)},${locationY.toFixed(1)}`);
      },
      onPanResponderRelease: () => {
        setCurrentPath((prev) => {
          if (prev) setPaths((existing) => [...existing, prev]);
          return '';
        });
      },
    })
  ).current;

  const handleClear = () => {
    setPaths([]);
    setCurrentPath('');
    setQualityError(null);
  };

  const handleCancel = () => {
    handleClear();
    onCancel();
  };

  // Client-side pre-check only — a UX convenience so the recipient doesn't
  // wait for a round trip to learn their scribble wasn't enough. The server
  // (courier_finalize_proof_upload) independently re-computes and enforces
  // the same thresholds and never trusts this check; see
  // src/lib/proofMetadata.ts for the shared threshold constants.
  const handleSave = () => {
    if (!hasDrawn || saving) return;

    const metrics = computeSignatureMetrics(paths);
    if (!isSignatureQualityAcceptable(metrics)) {
      setQualityError(SIGNATURE_TOO_SMALL_MESSAGE);
      return;
    }
    setQualityError(null);

    svgRef.current?.toDataURL((base64) => {
      onSave(`data:image/png;base64,${base64}`, metrics);
    });
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleCancel}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.xl }]}>
          <AppText variant="title" accessibilityRole="header">
            Recipient signature
          </AppText>
          <AppText variant="bodyMuted" style={styles.instructions}>
            Ask the recipient to sign below to confirm receipt of the delivery.
          </AppText>

          {error || qualityError ? (
            <AppText style={styles.errorText} accessibilityLiveRegion="polite">
              {error ?? qualityError}
            </AppText>
          ) : null}

          <View
            style={styles.canvasWrap}
            {...panResponder.panHandlers}
            accessibilityLabel="Signature drawing area. Draw with your finger or stylus."
            accessibilityRole="none"
          >
            <Svg ref={svgRef} width="100%" height="100%">
              <Rect x="0" y="0" width="100%" height="100%" fill="#FFFFFF" />
              {paths.map((d, index) => (
                <Path
                  key={index}
                  d={d}
                  stroke={STROKE_COLOR}
                  strokeWidth={3}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
              {currentPath ? (
                <Path
                  d={currentPath}
                  stroke={STROKE_COLOR}
                  strokeWidth={3}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : null}
            </Svg>
          </View>

          <View style={styles.actions}>
            <AppButton
              label="Clear"
              variant="outline"
              onPress={handleClear}
              disabled={saving || !hasDrawn}
              style={styles.actionButton}
              accessibilityHint="Erases the current signature so the recipient can sign again"
            />
            <AppButton
              label={saving ? 'Saving...' : 'Save Signature'}
              loading={saving}
              disabled={!hasDrawn}
              onPress={handleSave}
              style={styles.actionButton}
            />
          </View>
          <AppButton
            label="Cancel"
            variant="ghost"
            onPress={handleCancel}
            disabled={saving}
            accessibilityHint="Closes this dialog without saving a signature"
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(7, 16, 22, 0.7)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.backgroundAlt,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.xl,
    gap: spacing.md,
  },
  instructions: {
    marginBottom: spacing.xs,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  canvasWrap: {
    height: CANVAS_HEIGHT,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.divider,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  actionButton: {
    flex: 1,
  },
});
