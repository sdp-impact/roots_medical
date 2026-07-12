import { StyleSheet, View } from 'react-native';

import { colors, fontSize, fontWeight, radius, spacing } from '@/theme';
import { AppText } from './AppText';

export type PillTone = 'info' | 'success' | 'warning' | 'danger' | 'muted';

interface PillProps {
  label: string;
  tone?: PillTone;
  outlined?: boolean;
}

const toneStyles: Record<PillTone, { background: string; text: string; border: string }> = {
  info: { background: colors.infoSoft, text: colors.info, border: colors.info },
  success: { background: colors.successSoft, text: colors.success, border: colors.success },
  warning: { background: colors.warningSoft, text: colors.warning, border: colors.warning },
  danger: { background: colors.dangerSoft, text: colors.danger, border: colors.maroon },
  muted: { background: colors.divider, text: colors.textMuted, border: colors.dividerStrong },
};

export function Pill({ label, tone = 'muted', outlined = false }: PillProps) {
  const t = toneStyles[tone];
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: t.background },
        outlined && { borderWidth: 1, borderColor: t.border },
      ]}
    >
      <AppText style={{ color: t.text, fontSize: fontSize.xs, fontWeight: fontWeight.semibold }}>
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
});
