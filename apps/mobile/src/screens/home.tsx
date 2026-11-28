import { useRouter } from 'expo-router';
import { ArrowRight, ArrowUpRight, AudioLines, CircleDot, Clock3, Orbit, Puzzle, Settings2, Sparkles } from '../icons';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { discoveries, formatDay, integrations } from '../data';
import { Orb } from '../orb';
import { useJarvis } from '../state';
import { font, space } from '../theme';
import { BackButton, Copy, Display, IconButton, Label, Notice, PageHeading, Row, Rule, Screen, SectionHeading, Tag, useTactile } from '../ui';
import { Brand } from './entry';
import { DiscoveryRow } from './radar';

function BriefingFeature({ onPress }: { onPress: () => void }) {
  const tactile = useTactile();
  const { width } = useWindowDimensions();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Open daily briefing"
      onPress={() => { tactile(); onPress(); }}
      style={({ pressed }) => [styles.briefing, { opacity: pressed ? 0.88 : 1 }]}>
      <View pointerEvents="none" style={[styles.briefingArt, width < 360 && { right: -12 }]}>
        <View style={styles.orbitGuide} />
        <View style={[styles.orbitGuide, { width: 226, height: 226 }]} />
        <Orb size={width < 360 ? 135 : 180} />
      </View>
      <View style={styles.heroTop}>
        <Sparkles size={13} strokeWidth={1.7} color="#D4EEA1" />
        <Text style={styles.heroLabel}>DAILY BRIEFING</Text>
      </View>
      <View style={styles.heroContent}>
        <Text style={[styles.heroTitle, width < 360 && { fontSize: 34, lineHeight: 35 }]}>A little clarity{'\n'}for today.</Text>
        <View style={styles.heroLink}>
          <Text style={styles.heroLinkText}>Open briefing</Text>
          <ArrowRight size={15} strokeWidth={1.8} color="#D4EEA1" />
        </View>
      </View>
    </Pressable>
  );
}

export function Home() {
  const router = useRouter();
  const { colors, prefs } = useJarvis();
  const tactile = useTactile();
  const { width } = useWindowDimensions();
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en', {
    hour: 'numeric', hourCycle: 'h23', timeZone: prefs.profile.timezone,
  }).format(now));
  const greeting = hour < 12 ? 'Good morning,' : hour < 18 ? 'Good afternoon,' : 'Good evening,';
  const greetingSize = width < 360 ? 51 : 60;
  const connected = integrations.filter(item => prefs.plugins.includes(item.id));
  const links = [
    { title: 'Assistant', icon: Orbit, path: '/assistant' },
    { title: 'Voice Mode', icon: AudioLines, path: '/voice' },
  ] as const;

  return <Screen>
    <View style={styles.topbar}>
      <Brand />
      <View style={styles.topActions}>
        <IconButton icon={Settings2} label="Settings" onPress={() => router.push('/settings')} />
      </View>
    </View>
    <View style={styles.intro}>
      <Label>{formatDay(now, prefs.profile.language, prefs.profile.timezone).toLocaleUpperCase()}</Label>
      <View style={styles.greeting}>
        <Display size={greetingSize}>{greeting}</Display>
        <Display size={greetingSize} italic accent>{prefs.profile.name}.</Display>
      </View>
      <View style={styles.status}>
        <View style={[styles.dot, { backgroundColor: colors.accent }]} />
        <Copy tone="muted" weight="semibold" style={{ fontSize: 12, lineHeight: 18 }}>Intelligence preview</Copy>
      </View>
    </View>
    <BriefingFeature onPress={() => router.push('/briefing')} />
    <View style={styles.shortcuts}>
      {links.map(({ title, icon: Icon, path }) => (
        <Pressable key={path} accessibilityRole="button" accessibilityLabel={title} onPress={() => { tactile(); router.push(path); }}
          style={({ pressed }) => [styles.shortcut, {
            backgroundColor: pressed ? colors.raised : colors.surface, borderColor: colors.border,
          }]}>
          <Icon size={19} strokeWidth={1.7} color={colors.accent} />
          <Copy weight="bold" style={{ flex: 1, fontSize: 13, lineHeight: 17 }}>{title}</Copy>
          <ArrowUpRight size={14} strokeWidth={1.6} color={colors.faint} />
        </Pressable>
      ))}
    </View>
    <View style={styles.section}>
      <SectionHeading title="Top discoveries" action="Radar" onPress={() => router.push('/radar')} />
      <Rule />
      {discoveries.slice(0, 2).map(item => <DiscoveryRow key={item.id} item={item} compact />)}
    </View>
    <View style={styles.section}>
      <SectionHeading title="Personal insights" />
      <View style={[styles.insight, { borderLeftColor: colors.accent }]}>
        <Label accent>EXAMPLE INSIGHT</Label>
        <Display size={29}>Make a little time for discovery.</Display>
        <Copy tone="muted">Save one story to come back to when you have a quieter moment.</Copy>
      </View>
    </View>
    <View style={styles.section}>
      <SectionHeading title="Connected apps" action="Plugins" onPress={() => router.push('/plugins')} />
      {connected.length === 0 ? <Row icon={Puzzle} title="No live connections" subtitle="Explore integration previews in Plugins." onPress={() => router.push('/plugins')} /> :
        connected.map(item => <Row key={item.id} icon={Puzzle} title={item.name} subtitle="Connected preview" onPress={() => router.push({ pathname: '/integration/[id]', params: { id: item.id } })} />)}
    </View>
  </Screen>;
}

export function Briefing() {
  const router = useRouter();
  const { prefs } = useJarvis();
  return <Screen full>
    <PageHeading title="Your daily briefing" description={formatDay(new Date(), prefs.profile.language, prefs.profile.timezone)} back={<BackButton />} />
    <Notice icon={CircleDot} text="Sample briefing using example discoveries and insights." />
    <View style={{ gap: 12, marginTop: 16, marginBottom: 10 }}>
      <Tag>5 MIN BRIEFING</Tag>
      <Display size={36}>A bit of perspective before the day gets busy.</Display>
      <Copy tone="muted">Start with two ideas from Radar and a small suggestion for making space to think.</Copy>
    </View>
    {discoveries.slice(0, 2).map(item => <DiscoveryRow key={item.id} item={item} />)}
    <Row icon={Clock3} title="Make room for focus" subtitle="Try a short, protected block for one thing you care about." />
    <Row icon={Orbit} title="Explore in Assistant" subtitle="Open a conversation preview about the briefing." onPress={() => router.push('/assistant')} />
  </Screen>;
}

const styles = StyleSheet.create({
  topbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  intro: { marginTop: 25, marginBottom: 22, gap: 10 },
  greeting: { gap: 0, alignItems: 'flex-start' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 2 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  briefing: { backgroundColor: '#1C2A20', overflow: 'hidden', borderColor: '#405442', borderWidth: 1, borderRadius: 23, minHeight: 205, justifyContent: 'space-between', padding: 20, gap: 30 },
  briefingArt: { position: 'absolute', right: -3, top: 9, bottom: 0, justifyContent: 'center', alignItems: 'center' },
  orbitGuide: { position: 'absolute', width: 186, height: 186, borderRadius: 125, borderWidth: StyleSheet.hairlineWidth, borderColor: '#536750', opacity: 0.65 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroLabel: { color: '#D4EEA1', fontFamily: font.bold, fontSize: 10, letterSpacing: 1.65 },
  heroContent: { alignSelf: 'flex-start', gap: 12 },
  heroTitle: { color: '#F2F0E8', fontFamily: font.display, fontSize: 38, lineHeight: 38, includeFontPadding: false },
  heroLink: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  heroLinkText: { color: '#D4EEA1', fontFamily: font.bold, fontSize: 12 },
  shortcuts: { flexDirection: 'row', gap: 9, marginTop: 12 },
  shortcut: { flex: 1, minHeight: 52, borderWidth: 1, borderRadius: 13, paddingHorizontal: 11, paddingVertical: 8, gap: 8, flexDirection: 'row', alignItems: 'center' },
  section: { marginTop: 24 },
  insight: { borderLeftWidth: 2, paddingLeft: 15, paddingVertical: 4, gap: 7 },
});
