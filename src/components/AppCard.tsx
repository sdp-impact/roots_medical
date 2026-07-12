import { PropsWithChildren } from 'react';
import { Pressable, StyleSheet, View, ViewStyle } from 'react-native';

import { colors, radius, spacing } from '@/theme';

interface AppCardProps extends PropsWithChildren {
  onPress?: () => void;
  variant?: 'panel' | 'slate' | 'outline';
  style?: ViewStyle;
}

export function AppCard({ children, onPress, variant = 'panel', style }: AppCardProps) {
  const content = (
    <View style={[styles.base, variantStyles[variant], style]}>{children}</View>
  );

  if (!onPress) return content;

  return (
    <Pressable onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  pressed: {
    opacity: 0.85,
  },
});

const variantStyles = StyleSheet.create({
  panel: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  slate: {
    backgroundColor: colors.slateMuted,
    borderWidth: 1,
    borderColor: colors.slateBorder,
  },
  outline: {
    backgroundColor: colors.transparent,
    borderWidth: 1,
    borderColor: colors.dividerStrong,
  },
});
