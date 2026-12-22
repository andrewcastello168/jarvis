import { useColorScheme } from 'react-native';

export const dark = {
  success: '#89D7BC',
  settings: '#0C111C',
  divider: '#293447',
  background: '#0C111C',
  surface: '#151D2A',
  raised: '#192334',
  ink: '#F2F4FB',
  muted: '#A4B1C6',
  faint: '#92A1BC',
  border: '#293447',
  accent: '#B0B2FF',
  onAccent: '#101632',
  accentWash: '#232D48',
  danger: '#FFA8A2',
  warning: '#F0C98A',
} as const;

export const light: Record<keyof typeof dark, string> = {
  success: '#116B55',
  settings: '#F6F8FD',
  divider: '#DCE3EE',
  background: '#F6F8FD',
  surface: '#FFFFFF',
  raised: '#ECF0FA',
  ink: '#151C30',
  muted: '#59677E',
  faint: '#556485',
  border: '#DCE3EE',
  accent: '#504CB8',
  onAccent: '#FFFFFF',
  accentWash: '#E8EAFE',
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
export const metrics = { target: 44, maxWidth: 640, screenPadding: 20, radius: 18, heroRadius: 24 };

export const scrim = 'rgba(4,8,17,0.63)';
