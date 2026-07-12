import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { colors, radius, spacing } from '@/theme';
import { AppText } from './AppText';

export type BannerTone = 'info' | 'success' | 'warning';

export interface BannerData {
  // Used by the caller to dedupe — never shown twice for the same id within
  // a session. Not rendered.
  id: string;
  title: string;
  message?: string;
  tone?: BannerTone;
}

interface BannerProps {
  banner: BannerData | null;
  onDismiss: () => void;
  // Pass null for a persistent banner (e.g. a connection warning that
  // should stay until the condition clears, not time out).
  autoDismissMs?: number | null;
}

const toneIcon: Record<BannerTone, keyof typeof Ionicons.glyphMap> = {
  info: 'information-circle',
  success: 'checkmark-circle',
  warning: 'warning',
};

const toneColor: Record<BannerTone, string> = {
  info: colors.info,
  success: colors.success,
  warning: colors.warning,
};

// Single reusable banner used both for operational notifications (new
// assignment, status change, etc.) and as the realtime connection warning —
// same visual language, different tone/persistence.
export function Banner({ banner, onDismiss, autoDismissMs = 5000 }: BannerProps) {
  useEffect(() => {
    if (!banner || autoDismissMs === null) return;
    const timer = setTimeout(onDismiss, autoDismissMs);
    return () => clearTimeout(timer);
  }, [banner, onDismiss, autoDismissMs]);

  if (!banner) return null;

  const tone = banner.tone ?? 'info';

  return (
    <Pressable onPress={onDismiss} style={styles.banner} accessibilityRole="alert">
      <Ionicons name={toneIcon[tone]} size={18} color={toneColor[tone]} style={styles.icon} />
      <View style={styles.textWrap}>
        <AppText variant="subtitle" style={styles.title}>
          {banner.title}
        </AppText>
        {banner.message ? <AppText variant="caption">{banner.message}</AppText> : null}
      </View>
      <Ionicons name="close" size={16} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  icon: {
    marginTop: 2,
  },
  textWrap: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 14,
  },
});
