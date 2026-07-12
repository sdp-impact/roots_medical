// Dark premium clinical logistics palette, recovered from the Roots Medical
// Courier brand pack (RMC_Claude_Handoff_Pack/02_DESIGN_AESTHETIC_GUIDE.md).

export const colors = {
  // Backgrounds
  background: '#0B151C',
  backgroundAlt: '#071016',
  panel: '#152530',
  panelAlt: '#1B2E3B',

  // Slate-blue surfaces
  slate: '#2D4961',
  slateMuted: '#263F57',
  slateBorder: '#3A5670',

  // Text
  textPrimary: '#F7F2E1',
  textSecondary: '#C9C2A8',
  textMuted: '#8C9AA6',
  textInverse: '#0B151C',

  // Brand accent
  maroon: '#7A252A',
  maroonMuted: '#6D1F24',
  maroonSoft: 'rgba(122, 37, 42, 0.16)',

  // Dividers
  divider: 'rgba(247, 242, 225, 0.12)',
  dividerStrong: 'rgba(247, 242, 225, 0.24)',

  // Status
  success: '#3F8F6C',
  successSoft: 'rgba(63, 143, 108, 0.16)',
  warning: '#C79A45',
  warningSoft: 'rgba(199, 154, 69, 0.16)',
  danger: '#B23A3A',
  dangerSoft: 'rgba(178, 58, 58, 0.16)',
  info: '#4C7EA8',
  infoSoft: 'rgba(76, 126, 168, 0.16)',

  // Utility
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
} as const;

export type ColorToken = keyof typeof colors;
