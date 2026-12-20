import { useColorScheme } from 'react-native';

export const dark = {
  success: '#89D7BC',
  settings: '#0B0B0C',
  divider: '#212124',
  background: '#0C111C',
  surface: '#111722',
  raised: '#192334',
  ink: '#EEF2F8',
  muted: '#A4B2CB',
  faint: '#92A1BC',
  border: '#2A3549',
  accent: '#A4ADFF',
  onAccent: '#101632',
  accentWash: '#222C4B',
  danger: '#FFA8A2',
  warning: '#F0C98A',
} as const;

export const light: Record<keyof typeof dark, string> = {
  success: '#116B55',
  settings: '#FFFFFF',
  divider: '#E6E6E8',
  background: '#F6F8FD',
  surface: '#FFFFFF',
  raised: '#ECF0FA',
  ink: '#151C30',
  muted: '#485875',
  faint: '#556485',
  border: '#D1DBED',
  accent: '#4353BA',
  onAccent: '#FFFFFF',
  accentWash: '#E8EBFF',
  danger: '#AD3029',
  warning: '#81480A',
};

export type Palette = Record<keyof typeof dark, string>;
export type Appearance = 'dark' | 'light' | 'system';

export function useAppTheme(appearance: Appearance) {
  const system = useColorScheme();
  const mode = appearance === 'system' ? system ?? 'light' : appearance;
  return { mode, colors: mode === 'dark' ? dark : light };
}

export const font = {
  regular: 'Manrope_400Regular',
  medium: 'Manrope_500Medium',
  semibold: 'Manrope_600SemiBold',
  bold: 'Manrope_700Bold',
  display: 'Manrope_700Bold',
  italic: 'Manrope_700Bold',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, section: 40 };
export const metrics = { target: 44, maxWidth: 640, screenPadding: 18, radius: 18, heroRadius: 24 };
