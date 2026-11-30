// Material You: a theme in the colours Android takes from the wallpaper
// (Android 12 and newer). The native BulwarkBuild module reads the device's
// tonal palettes; this maps them onto the app's tokens the way Material 3
// assigns tones to its colour roles (primary, secondary container, surface,
// on-surface-variant, outline variant...). Android shade 100 is tone 90,
// 200 is tone 80 and so on; 0 is white and 1000 black.

import { NativeModules, Platform } from 'react-native';
import type { BuiltinTheme } from './builtin-themes';

type Shade = '0' | '10' | '50' | '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900' | '1000';
export type TonalPalette = Record<Shade, string>;
export interface SystemPalettes {
  accent1: TonalPalette;
  accent2: TonalPalette;
  accent3: TonalPalette;
  neutral1: TonalPalette;
  neutral2: TonalPalette;
}

export const MATERIAL_YOU_THEME_ID = 'material-you';

/** `a` moved `t` of the way towards `b` (both "#rrggbb"): the tones between Android's shades. */
export function mix(a: string, b: string, t: number): string {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, '0')).join('')}`;
}

export function materialYouTheme(p: SystemPalettes): BuiltinTheme {
  const { accent1: a1, accent2: a2, neutral1: n1, neutral2: n2 } = p;
  // Dark surfaces: background tone 6, containers tone 12 (between shades 900 and 800).
  const darkBackground = mix(n1['900'], n1['1000'], 0.4);
  const darkContainer = mix(n1['900'], n1['800'], 0.2);
  return {
    id: MATERIAL_YOU_THEME_ID,
    name: 'Material You',
    description: 'Colours from your wallpaper, as Android uses them',
    light: {
      primary: a1['600'], primaryDark: a1['600'], textLink: a1['600'], navActive: a1['600'], fab: a1['100'],
      primaryForeground: a1['0'], fabForeground: a1['900'],
      primaryLight: a1['400'], borderFocus: a1['400'],
      accent: a2['100'], primaryBg: a2['100'], primaryBgHover: a2['100'], surfaceHover: a2['100'],
      accentForeground: a2['900'],
      secondary: n1['50'], surface: n1['50'], secondaryForeground: n1['900'],
      muted: n2['100'], surfaceActive: n2['100'],
      mutedForeground: n2['700'], textSecondary: n2['700'], textMuted: n2['700'], read: n2['700'], navInactive: n2['700'],
      text: n1['900'],
      background: n1['10'], textInverse: n1['10'],
      card: n1['50'], cardForeground: n1['900'], popover: n1['50'], popoverForeground: n1['900'],
      border: n2['200'], borderLight: n2['200'],
      selection: a1['100'], selectionForeground: a1['900'],
      unread: a1['700'],
    },
    dark: {
      primary: a1['200'], primaryDark: a1['200'], textLink: a1['200'], navActive: a1['200'], fab: a1['700'],
      primaryForeground: a1['800'], fabForeground: a1['100'],
      primaryLight: a1['400'], borderFocus: a1['400'],
      accent: a2['700'], primaryBg: a2['700'], primaryBgHover: a2['700'], surfaceHover: a2['700'],
      accentForeground: a2['100'],
      secondary: darkContainer, surface: darkContainer, secondaryForeground: n1['100'],
      muted: n2['700'], surfaceActive: n2['700'],
      mutedForeground: n2['200'], textSecondary: n2['200'], textMuted: n2['200'], read: n2['200'], navInactive: n2['200'],
      text: n1['100'],
      background: darkBackground, textInverse: darkBackground,
      card: darkContainer, cardForeground: n1['100'], popover: darkContainer, popoverForeground: n1['100'],
      border: n2['700'], borderLight: n2['700'],
      selection: a1['700'], selectionForeground: a1['100'],
      unread: a1['200'],
    },
  };
}

function devicePalettes(): SystemPalettes | null {
  try {
    if (Platform.OS !== 'android') return null;
    const p = NativeModules.BulwarkBuild?.systemPalette as SystemPalettes | undefined;
    return p?.accent1?.['600'] && p.neutral1?.['900'] ? p : null;
  } catch {
    // No native module (tests, older native code).
    return null;
  }
}

/** The Material You theme on a device that has one (Android 12 and newer), read at start-up. */
export const MATERIAL_YOU_THEME: BuiltinTheme | null = (() => {
  const p = devicePalettes();
  return p ? materialYouTheme(p) : null;
})();
