import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowUpRight, CalendarDays, CircleAlert, Clock3, CodeXml, LibraryBig, LockKeyhole, Puzzle } from '../icons';
import { Pressable, StyleSheet, View } from 'react-native';
import { integrations } from '../data';
import { toggleItem, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Display, Label, Notice, PageHeading, Row, Screen, SectionHeading, StateView, Tag, useTactile } from '../ui';

const icons = { lapse: Clock3, github: CodeXml, calendar: CalendarDays, reading: LibraryBig } as const;

export function Plugins() {
  const router = useRouter();
  const { colors, prefs } = useJarvis();
  const tactile = useTactile();
  const open = (id: string) => router.push({ pathname: '/integration/[id]', params: { id } });

  return <Screen>
    <PageHeading title="Plugins" description="Bring the tools you use into your daily context." />
    <Label accent>FEATURED PREVIEW</Label>
    <Pressable accessibilityRole="link" accessibilityLabel="View Lapse integration" onPress={() => { tactile(); open('lapse'); }}
      style={({ pressed }) => [styles.feature, { backgroundColor: '#1C2A20', opacity: pressed ? 0.83 : 1 }]}>
      <View style={styles.featureTop}>
        <View style={styles.featureMark}><Clock3 size={31} color="#D4EEA1" strokeWidth={1.5} /></View>
        <ArrowUpRight size={20} color="#D4EEA1" strokeWidth={1.6} />
      </View>
      <Display size={41} style={{ color: '#F2F0E8' }}>Lapse</Display>
      <Copy style={{ color: '#C8D2C3' }}>Bring expiry dates and reminders into your daily view.</Copy>
      <Copy weight="bold" style={{ color: '#D4EEA1', fontSize: 12 }}>{prefs.plugins.includes('lapse') ? 'Connected preview' : 'Integration preview'}</Copy>
    </Pressable>
    <View style={{ marginTop: space.xl }}>
      <SectionHeading title="Explore integrations" />
      {integrations.slice(1).map(item => <Row key={item.id} icon={icons[item.id]} title={item.name}
        subtitle={`${item.available ? prefs.plugins.includes(item.id) ? 'Connected preview' : 'Preview' : 'Planned'} · ${item.description}`}
        onPress={() => open(item.id)} />)}
      <Copy tone="muted" style={{ marginTop: 15, color: colors.muted }}>Live connections will be added in a future phase.</Copy>
    </View>
  </Screen>;
}

export function Integration() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { prefs, update } = useJarvis();
  const item = integrations.find(entry => entry.id === id);
  if (!item) return <Screen full><BackButton fallback="/plugins" />
    <StateView icon={CircleAlert} title="Integration unavailable" description="This integration isn’t part of the preview." action="Back to Plugins" onPress={() => router.replace('/plugins')} />
  </Screen>;
  const connected = prefs.plugins.includes(item.id);
  return <Screen full>
    <PageHeading title={item.name} description={item.description} back={<BackButton fallback="/plugins" />} />
    <Tag>{item.available ? connected ? 'Connected preview' : 'Preview' : 'Planned integration'}</Tag>
    <View style={styles.details}>
      <Notice icon={Puzzle} text={connected ? 'The connected state is only shown on this device. No external account was linked.' : 'This integration is a preview. No account or permissions are requested.'} />
      <SectionHeading title="Permissions preview" />
      {item.permissions.map(permission => <Row key={permission} icon={LockKeyhole} title={permission} />)}
      {item.available && <View style={{ marginTop: space.md }}>
        <Button label={connected ? 'Reset connection preview' : 'Try connected preview'} kind={connected ? 'outline' : 'primary'} onPress={() => {
          update(current => ({ ...current, plugins: toggleItem(current.plugins, item.id) }));
        }} />
      </View>}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  feature: { marginTop: 9, borderWidth: 1, borderColor: '#405442', borderRadius: 23, padding: 17, gap: 9 },
  featureTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  featureMark: { width: 58, height: 58, borderRadius: 17, backgroundColor: '#2B3B2A', alignItems: 'center', justifyContent: 'center' },
  details: { marginTop: space.lg },
});
