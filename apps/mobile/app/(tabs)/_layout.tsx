import { Tabs } from 'expo-router';
import { BookOpen, Orbit, Radar, Settings2, type LucideIcon } from '../../src/icons';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useJarvis } from '../../src/state';
import { font } from '../../src/theme';
import { useTactile } from '../../src/ui';

const tabs: { name: string; title: string; icon: LucideIcon }[] = [
  { name: 'radar', title: 'Radar', icon: Radar },
  { name: 'briefing', title: 'Briefing', icon: BookOpen },
  { name: 'assistant', title: 'Assistant', icon: Orbit },
  { name: 'settings', title: 'Settings', icon: Settings2 },
];

export default function TabLayout() {
  const { colors } = useJarvis();
  const insets = useSafeAreaInsets();
  const tactile = useTactile();
  return (
    <Tabs backBehavior="history" screenListeners={{ tabPress: tactile }} screenOptions={{
      headerShown: false,
      sceneStyle: { backgroundColor: colors.background },
      tabBarActiveTintColor: colors.accent,
      tabBarInactiveTintColor: colors.muted,
      tabBarHideOnKeyboard: true,
      tabBarLabelPosition: 'below-icon',
      tabBarLabelStyle: { fontFamily: font.bold, fontSize: 11, lineHeight: 15 },
      tabBarItemStyle: { paddingTop: 2 },
      tabBarStyle: {
        height: 65 + insets.bottom,
        paddingTop: 5,
        paddingBottom: Math.max(insets.bottom, 7),
        backgroundColor: colors.background,
        borderTopColor: colors.border,
        borderTopWidth: StyleSheet.hairlineWidth,
        elevation: 0,
      },
    }}>
      {tabs.map(({ name, title, icon: Icon }) => <Tabs.Screen key={name} name={name} options={{
        title,
        tabBarAccessibilityLabel: title,
        tabBarIcon: ({ color, focused }) => <Icon color={color} size={21} strokeWidth={focused ? 2 : 1.6} />,
      }} />)}
      <Tabs.Screen name="home" options={{ href: null }} />
      <Tabs.Screen name="personal" options={{ href: null }} />
    </Tabs>
  );
}
