import { StyleProp, Text, TextProps, TextStyle } from 'react-native';

import { colors, fontSize, fontWeight, letterSpacing, lineHeight } from '@/theme';

type Variant =
  | 'display'
  | 'heading'
  | 'title'
  | 'subtitle'
  | 'body'
  | 'bodyMuted'
  | 'label'
  | 'caption'
  | 'eyebrow';

interface AppTextProps extends TextProps {
  variant?: Variant;
  color?: string;
  style?: StyleProp<TextStyle>;
}

const variantStyles: Record<Variant, TextStyle> = {
  display: {
    fontSize: fontSize['4xl'],
    fontWeight: fontWeight.light,
    color: colors.textPrimary,
    letterSpacing: letterSpacing.tight,
    lineHeight: fontSize['4xl'] * lineHeight.tight,
  },
  heading: {
    fontSize: fontSize['2xl'],
    fontWeight: fontWeight.light,
    color: colors.textPrimary,
    letterSpacing: letterSpacing.tight,
    lineHeight: fontSize['2xl'] * lineHeight.tight,
  },
  title: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    lineHeight: fontSize.lg * lineHeight.normal,
  },
  subtitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
    lineHeight: fontSize.md * lineHeight.normal,
  },
  body: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
    lineHeight: fontSize.base * lineHeight.relaxed,
  },
  bodyMuted: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
    lineHeight: fontSize.base * lineHeight.relaxed,
  },
  label: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    letterSpacing: letterSpacing.wide,
  },
  caption: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.regular,
    color: colors.textMuted,
  },
  eyebrow: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
    color: colors.maroon,
    letterSpacing: letterSpacing.wider,
    textTransform: 'uppercase',
  },
};

export function AppText({ variant = 'body', color, style, ...rest }: AppTextProps) {
  return (
    <Text style={[variantStyles[variant], color ? { color } : null, style]} {...rest} />
  );
}
