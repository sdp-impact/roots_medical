import { Modal, StyleSheet, View } from 'react-native';

import { colors, radius, spacing } from '@/theme';
import { AppButton } from './AppButton';
import { AppText } from './AppText';

interface ConfirmModalProps {
  visible: boolean;
  title: string;
  message: string;
  primaryLabel: string;
  onPrimary: () => void;
  primaryVariant?: 'primary' | 'outline';
  primaryLoading?: boolean;
  secondaryLabel?: string;
  onSecondary?: () => void;
  error?: string | null;
}

export function ConfirmModal({
  visible,
  title,
  message,
  primaryLabel,
  onPrimary,
  primaryVariant = 'primary',
  primaryLoading = false,
  secondaryLabel = 'Cancel',
  onSecondary,
  error,
}: ConfirmModalProps) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onSecondary}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <AppText variant="title">{title}</AppText>
          <AppText variant="bodyMuted" style={styles.message}>
            {message}
          </AppText>
          {error ? (
            <AppText style={styles.errorText}>{error}</AppText>
          ) : null}
          <View style={styles.actions}>
            <AppButton
              label={primaryLabel}
              variant={primaryVariant}
              fullWidth
              loading={primaryLoading}
              onPress={onPrimary}
            />
            {onSecondary ? (
              <AppButton label={secondaryLabel} variant="ghost" fullWidth onPress={onSecondary} />
            ) : null}
          </View>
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
  message: {
    marginBottom: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
    marginBottom: spacing.sm,
  },
  actions: {
    gap: spacing.sm,
  },
});
