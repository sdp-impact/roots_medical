import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { colors, spacing } from '@/theme';
import { AppText } from './AppText';

interface ScreenHeaderProps {
  eyebrow: string;
  title: string;
  subtitle?: string;
  showBack?: boolean;
  rightAction?: React.ReactNode;
}

export function ScreenHeader({
  eyebrow,
  title,
  subtitle,
  showBack = false,
  rightAction,
}: ScreenHeaderProps) {
  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        {showBack ? (
          <Ionicons
            name="chevron-back"
            size={20}
            color={colors.textSecondary}
            onPress={() => router.back()}
          />
        ) : (
          <View />
        )}
        {rightAction}
      </View>
      <AppText variant="eyebrow">{eyebrow}</AppText>
      <AppText variant="heading">{title}</AppText>
      {subtitle ? <AppText variant="bodyMuted">{subtitle}</AppText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.md,
    marginBottom: spacing.xl,
    gap: spacing.xs,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
    minHeight: 20,
  },
});
