import { useColorScheme } from 'react-native';

export const dark = {
  background: '#111310',
  surface: '#1B1E19',
  raised: '#242822',
  ink: '#F2F0E8',
  muted: '#B2B8AB',
  faint: '#969E91',
  border: '#353C33',
  accent: '#D4EEA1',
  onAccent: '#172015',
  accentWash: '#253323',
  danger: '#FFB0A8',
  warning: '#EAD396',
} as const;

export const light: Record<keyof typeof dark, string> = {
  background: '#F7F6EF',
  surface: '#F0F0E7',
  raised: '#E7EBDD',
  ink: '#1B251C',
  muted: '#4D594B',
  faint: '#586653',
  border: '#CDD4C5',
  accent: '#426321',
  onAccent: '#FFFFFF',
  accentWash: '#E3EDCF',
  danger: '#9E392F',
  warning: '#6C541A',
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
  display: 'InstrumentSerif_400Regular',
  italic: 'InstrumentSerif_400Regular_Italic',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, section: 40 };
export const metrics = { target: 44, maxWidth: 640, screenPadding: 22, radius: 18, heroRadius: 24 };
