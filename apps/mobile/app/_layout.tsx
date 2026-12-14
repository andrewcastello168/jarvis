import { InstrumentSerif_400Regular } from '@expo-google-fonts/instrument-serif/400Regular';
import { InstrumentSerif_400Regular_Italic } from '@expo-google-fonts/instrument-serif/400Regular_Italic';
import { Manrope_400Regular } from '@expo-google-fonts/manrope/400Regular';
import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_600SemiBold } from '@expo-google-fonts/manrope/600SemiBold';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform, StatusBar, View } from 'react-native';
import { AppProvider, useJarvis } from '../src/state';
import { PushBridge } from '../src/screens/proactive';
import { LoadingView } from '../src/ui';

if (Platform.OS !== 'web') void SplashScreen.preventAutoHideAsync().catch(() => {});

function Navigation() {
  const { colors, mode, reducedMotion, ready, account } = useJarvis();
  const [loaded, fontError] = useFonts({
    Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold,
    InstrumentSerif_400Regular, InstrumentSerif_400Regular_Italic,
  });

  useEffect(() => {
    if ((loaded || fontError) && ready && Platform.OS !== 'web') void SplashScreen.hideAsync().catch(() => {});
  }, [fontError, loaded, ready]);

  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.background, paddingHorizontal: 22, paddingVertical: 36 }}>
    <LoadingView />
  </View>;

  return <>
    <PushBridge />
    <StatusBar barStyle={mode === 'dark' ? 'light-content' : 'dark-content'} />
    <Stack screenOptions={{
      headerShown: false,
      contentStyle: { backgroundColor: colors.background },
      animation: reducedMotion ? 'none' : 'fade',
    }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={!account}>
        <Stack.Screen name="welcome" />
        <Stack.Screen name="login" />
        <Stack.Screen name="register" />
      </Stack.Protected>
      <Stack.Protected guard={!!account && !account.profile.onboardedAt}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={!!account?.profile.onboardedAt}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="article/[id]" />
        <Stack.Screen name="channel/[id]" />
        <Stack.Screen name="plugins" />
        <Stack.Screen name="briefing" />
        <Stack.Screen name="briefing-history" />
        <Stack.Screen name="briefing-detail/[id]" />
        <Stack.Screen name="notifications/index" />
        <Stack.Screen name="notifications/[id]" />
        <Stack.Screen name="history" />
        <Stack.Screen name="integration/[id]" />
        <Stack.Screen name="plugin-action/[id]" />
        <Stack.Screen name="preference/[id]" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="ai-usage" />
        <Stack.Screen name="profile-edit" />
        <Stack.Screen name="interests" />
        <Stack.Screen name="goals" />
        <Stack.Screen name="voice" options={{ presentation: 'fullScreenModal', animation: reducedMotion ? 'none' : 'slide_from_bottom' }} />
      </Stack.Protected>
    </Stack>
  </>;
}

export default function RootLayout() {
  return <AppProvider><Navigation /></AppProvider>;
}
