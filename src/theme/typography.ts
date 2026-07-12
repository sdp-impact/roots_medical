// Marketing surfaces use large, editorial-weight type. App/dashboard surfaces
// use the compact SaaS scale (sm/base/md) for high-density screens.

export const fontSize = {
  xs: 12,
  sm: 13,
  base: 15,
  md: 17,
  lg: 20,
  xl: 24,
  '2xl': 30,
  '3xl': 38,
  '4xl': 48,
} as const;

export const fontWeight = {
  light: '300',
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const lineHeight = {
  tight: 1.15,
  normal: 1.35,
  relaxed: 1.6,
} as const;

export const letterSpacing = {
  tight: -0.4,
  normal: 0,
  wide: 0.6,
  wider: 1.4,
} as const;

export type FontSizeToken = keyof typeof fontSize;
export type FontWeightToken = keyof typeof fontWeight;
