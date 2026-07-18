import { useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing } from '@/theme';
import { exceptionTypeLabel } from '@/lib/deliveryDisplay';
import {
  ReportExceptionErrorCode,
  createExceptionPhotoUpload,
  reportException,
} from '@/lib/courierQueries';
import { readLocalFile } from '@/lib/localFile';
import { uploadExceptionPhoto } from '@/lib/proofStorage';
import { withDetail } from '@/lib/errorDetail';
import { ExceptionType } from '@/types/db';
import { AppButton } from './AppButton';
import { AppText } from './AppText';
import { Pill } from './Pill';

const EXCEPTION_TYPES = Object.keys(exceptionTypeLabel) as ExceptionType[];
const GENERIC_REPORT_ERROR = "We couldn't report this exception. Please try again.";
const MIN_OTHER_NOTES_LENGTH = 10;

function reportErrorMessage(code: ReportExceptionErrorCode): string {
  switch (code) {
    case 'NOT_A_COURIER':
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available to your account.';
    case 'DELIVERY_LOCKED':
      return 'This delivery has already been completed or cancelled.';
    case 'ALREADY_EXCEPTION':
      return 'This delivery already has an open exception.';
    case 'NOTES_REQUIRED':
      return 'Please describe what happened.';
    case 'NOTES_TOO_SHORT':
      return `Please provide at least ${MIN_OTHER_NOTES_LENGTH} characters describing "Other".`;
    case 'PROOF_PATH_MISMATCH':
    case 'UPLOAD_NOT_FOUND':
      return "We couldn't attach that photo. Please try again without it, or retake it.";
    default:
      return GENERIC_REPORT_ERROR;
  }
}

interface ExceptionReportModalProps {
  visible: boolean;
  deliveryId: string;
  onClose: () => void;
  onReported: () => void;
}

export function ExceptionReportModal({ visible, deliveryId, onClose, onReported }: ExceptionReportModalProps) {
  const insets = useSafeAreaInsets();
  const [exceptionType, setExceptionType] = useState<ExceptionType | null>(null);
  const [notes, setNotes] = useState('');
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setExceptionType(null);
    setNotes('');
    setPhotoUri(null);
    setError(null);
  };

  const handleClose = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const handleCapturePhoto = async () => {
    if (capturing) return;
    setCapturing(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setError('Camera access is required to attach a photo. Enable it in your device settings.');
        setCapturing(false);
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ quality: 0.8, allowsEditing: false });
      if (result.canceled || result.assets.length === 0) {
        setCapturing(false);
        return;
      }
      const asset = result.assets[0];
      const manipulated = await ImageManipulator.manipulateAsync(asset.uri, [], {
        compress: 0.85,
        format: ImageManipulator.SaveFormat.JPEG,
      });
      setPhotoUri(manipulated.uri);
      setCapturing(false);
    } catch (err) {
      console.warn('Failed to capture exception photo:', err);
      setCapturing(false);
      setError('Could not capture that photo. You can continue without one.');
    }
  };

  const handleSubmit = async () => {
    if (submitting || !exceptionType) return;

    if (!notes.trim()) {
      setError('Please describe what happened.');
      return;
    }
    if (exceptionType === 'other' && notes.trim().length < MIN_OTHER_NOTES_LENGTH) {
      setError(`Please provide at least ${MIN_OTHER_NOTES_LENGTH} characters describing "Other".`);
      return;
    }

    setSubmitting(true);
    setError(null);

    let photo: { storagePath: string; mimeType: string; fileSizeBytes: number } | undefined;

    if (photoUri) {
      try {
        const fileContents = await readLocalFile(photoUri);
        const uploadIntent = await createExceptionPhotoUpload(deliveryId, 'image/jpeg', fileContents.byteLength);
        if (uploadIntent.errorCode || !uploadIntent.storagePath) {
          const reason = uploadIntent.errorCode ?? uploadIntent.error ?? 'no storagePath returned';
          console.warn('Failed to authorize exception photo upload:', reason);
          setSubmitting(false);
          setError(withDetail("We couldn't attach that photo. Please try again without it.", reason));
          return;
        }

        const uploadResult = await uploadExceptionPhoto(uploadIntent.storagePath, fileContents.arrayBuffer, 'image/jpeg');
        if (uploadResult.error) {
          console.warn('Failed to upload exception photo to storage:', uploadResult.error);
          setSubmitting(false);
          setError(withDetail("We couldn't attach that photo. Please try again without it.", uploadResult.error));
          return;
        }

        photo = { storagePath: uploadIntent.storagePath, mimeType: 'image/jpeg', fileSizeBytes: fileContents.byteLength };
      } catch (err) {
        console.warn('Unexpected error attaching exception photo:', err);
        setSubmitting(false);
        setError(withDetail("We couldn't attach that photo. Please try again without it.", err));
        return;
      }
    }

    const result = await reportException(deliveryId, exceptionType, notes.trim(), photo);

    setSubmitting(false);

    if (result.errorCode) {
      setError(reportErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to report exception:', result.error);
      setError(GENERIC_REPORT_ERROR);
      return;
    }

    reset();
    onReported();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.xl }]}>
          <View style={styles.header}>
            <AppText variant="title">Report Exception</AppText>
            <Ionicons name="close" size={22} color={colors.textSecondary} onPress={handleClose} />
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            {error ? <AppText style={styles.errorText}>{error}</AppText> : null}

            <AppText variant="label" style={styles.fieldLabel}>
              WHAT HAPPENED?
            </AppText>
            <View style={styles.typeGrid}>
              {EXCEPTION_TYPES.map((type) => (
                <Pressable key={type} onPress={() => setExceptionType(type)} disabled={submitting}>
                  <Pill
                    label={exceptionTypeLabel[type]}
                    tone={exceptionType === type ? 'danger' : 'muted'}
                    outlined={exceptionType !== type}
                  />
                </Pressable>
              ))}
            </View>

            <AppText variant="label" style={styles.fieldLabel} nativeID="exceptionNotesLabel">
              NOTES (REQUIRED)
            </AppText>
            <TextInput
              value={notes}
              onChangeText={setNotes}
              placeholder="Describe what happened"
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.textArea]}
              multiline
              editable={!submitting}
              accessibilityLabel="Exception notes"
              accessibilityLabelledBy="exceptionNotesLabel"
            />

            <AppText variant="label" style={styles.fieldLabel}>
              PHOTO (OPTIONAL)
            </AppText>
            {photoUri ? (
              <View style={styles.photoPreviewBlock}>
                <Image source={{ uri: photoUri }} style={styles.photoPreview} accessibilityLabel="Exception photo preview" />
                <AppButton label="Retake Photo" variant="outline" onPress={handleCapturePhoto} disabled={submitting} />
              </View>
            ) : (
              <AppButton
                label={capturing ? 'Opening Camera…' : 'Add Photo'}
                variant="outline"
                loading={capturing}
                disabled={submitting}
                onPress={handleCapturePhoto}
              />
            )}

            <AppButton
              label="Submit Exception Report"
              size="lg"
              fullWidth
              style={styles.submitButton}
              loading={submitting}
              disabled={!exceptionType || submitting}
              onPress={handleSubmit}
            />
          </ScrollView>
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
    maxHeight: '85%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  // flex: 1 is the fix: within sheet's maxHeight:'85%'-capped column layout,
  // this makes the ScrollView claim the remaining space after the header
  // above it, so its content becomes properly bounded and internally
  // scrollable instead of trying to grow to its own full content height
  // (which can exceed the sheet's cap and render clipped/unreachable).
  body: {
    flex: 1,
  },
  fieldLabel: {
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  typeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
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
    minHeight: 88,
    textAlignVertical: 'top',
  },
  photoPreviewBlock: {
    gap: spacing.sm,
  },
  photoPreview: {
    width: '100%',
    height: 160,
    borderRadius: radius.md,
    backgroundColor: colors.panelAlt,
  },
  submitButton: {
    marginTop: spacing.xl,
    marginBottom: spacing.md,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
    marginBottom: spacing.md,
  },
});
