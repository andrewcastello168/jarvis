import { useLocalSearchParams, useRouter } from 'expo-router';
import { AudioLines, Bell, CalendarClock } from '../icons';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useJarvis } from '../state';
import { CollectedArticle, DiscoverySources, LatestArticles } from './discovery';
import { ForYou, SavedArticles } from './radar-personal';
import { Explore, Following, useChannels } from './channels';
import { Button, Copy, IconButton, PageHeading, Row, Screen, Segments, Tag } from '../ui';
import { Brand } from './entry';

const sections = ['For You', 'Following', 'Explore', 'Saved'] as const;
const views = [...sections, 'Latest', 'Sources'] as const;

export function RadarScreen() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const { account, colors, prefs, client, online } = useJarvis();
  const router = useRouter();
  const initial = views.find(item => item === view) ?? 'For You';
  const [current, setCurrent] = useState<(typeof views)[number]>(initial);
  useEffect(() => { setCurrent(initial); }, [initial]);
  const schedule = account?.preferences.notifications;
  const channels = useChannels();
  const section = current === 'Latest' || current === 'Sources' ? 'Explore' : current;
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  async function reread() {
    if (!online || refreshing) return;
    setRefreshing(true);
    try {
      if (current === 'For You') await client.request('/radar/refresh', { method: 'POST' });
    } catch { /* Always reload stored articles, even if requesting ranking failed. */ }
    finally {
      channels.retry();
      setRevision(value => value + 1);
      setRefreshing(false);
    }
  }
  return <Screen refreshing={refreshing} onRefresh={reread}>
    <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16, gap: 6 }}>
      <View style={{ flex: 1 }}><Brand /></View>
      <IconButton label="Open Voice Mode" icon={AudioLines} onPress={() => router.push('/voice')} />
      <IconButton label="Notifications" icon={Bell} onPress={() => router.push('/notifications')} />
    </View>
    <Copy tone="muted">Good to see you, {prefs.profile.name.split(' ')[0] || 'there'}</Copy>
    <PageHeading title="Radar" action={channels.data && <Tag>{channels.data.length} following</Tag>} />
    <Segments compact values={sections} current={section} onChange={setCurrent} />
    {section === 'Explore' && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
      {(['Explore', 'Latest', 'Sources'] as const).map(name =>
        <Button key={name} label={name === 'Explore' ? 'Topics' : name} selected={name === current}
          kind={name === current ? 'outline' : 'quiet'} onPress={() => setCurrent(name)} />)}
    </View>}
    <View key={revision}>
    {current === 'Latest' && <LatestArticles />}
    {current === 'Sources' && <DiscoverySources />}
    {current === 'For You' && <>
      {schedule?.briefing && <View style={{ backgroundColor: colors.accentWash, borderRadius: 16, paddingHorizontal: 12, marginBottom: 18 }}>
        <Row icon={CalendarClock} title="Daily briefing" subtitle={schedule?.briefing ?
          schedule.briefingTime + ' · ' + prefs.profile.timezone.replaceAll('_', ' ') : 'Set your daily delivery time'}
          onPress={() => router.push(schedule?.briefing ? '/briefing' : '/preference/briefing')} />
      </View>}
      <ForYou channels={channels} explore={() => setCurrent('Explore')} />
    </>}
    {current === 'Following' && <Following channels={channels} explore={() => setCurrent('Explore')} />}
    {current === 'Explore' && <Explore channels={channels} />}
    {current === 'Saved' && <SavedArticles />}
    </View>
  </Screen>;
}

export function Article() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CollectedArticle id={typeof id === 'string' ? id : ''} />;
}
