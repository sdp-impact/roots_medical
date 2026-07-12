import { ActivityIndicator, Pressable, StyleSheet, ViewStyle } from 'react-native';

import { colors, fontSize, fontWeight, radius, spacing } from '@/theme';
import { AppText } from './AppText';

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost';
type Size = 'md' | 'lg';

interface AppButtonProps {
  label: string;
  onPress?: () => void;
  variant?: Variant;
  size?: Size;
  disabled?: boolean;
  loading?: boolean;
  fullWidth?: boolean;
  style?: ViewStyle;
  // Screen-reader-only by default; visible label comes from `label`. Set
  // accessibilityLabel to override what's announced when the visible text
  // alone would be ambiguous out of context.
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export function AppButton({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  fullWidth = false,
  style,
  accessibilityLabel,
  accessibilityHint,
}: AppButtonProps) {
  const isDisabled = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.base,
        sizeStyles[size],
        variantStyles[variant],
        fullWidth && styles.fullWidth,
        isDisabled && styles.disabled,
        pressed && !isDisabled && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={textColor[variant]} />
      ) : (
        <AppText
          variant="subtitle"
          color={textColor[variant]}
          style={{ fontWeight: fontWeight.semibold, fontSize: fontSize.base }}
        >
          {label}
        </AppText>
      )}
    </Pressable>
  );
}

const textColor: Record<Variant, string> = {
  primary: colors.textPrimary,
  secondary: colors.textInverse,
  outline: colors.textPrimary,
  ghost: colors.textPrimary,
};

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
  },
  fullWidth: {
    width: '100%',
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.85,
  },
});

const sizeStyles = StyleSheet.create({
  md: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
  },
  lg: {
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing['2xl'],
  },
});

const variantStyles = StyleSheet.create({
  primary: {
    backgroundColor: colors.maroon,
  },
  secondary: {
    backgroundColor: colors.textPrimary,
  },
  outline: {
    backgroundColor: colors.transparent,
    borderWidth: 1,
    borderColor: colors.dividerStrong,
  },
  ghost: {
    backgroundColor: colors.transparent,
  },
});
