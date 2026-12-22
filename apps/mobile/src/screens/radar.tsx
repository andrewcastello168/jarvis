import { useLocalSearchParams, useRouter } from 'expo-router';
import { AudioLines, Bell, Search } from '../icons';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useJarvis } from '../state';
import { CollectedArticle, DiscoverySources, LatestArticles } from './discovery';
import { ForYou, SavedArticles } from './radar-personal';
import { Explore, Following, useChannels } from './channels';
import { Button, IconButton, PageHeading, Screen, Segments } from '../ui';
import { Brand } from './entry';

const sections = ['For You', 'Following', 'Explore', 'Saved'] as const;
const views = [...sections, 'Latest', 'Sources'] as const;

export function RadarScreen() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const { client, online } = useJarvis();
  const router = useRouter();
  const initial = views.find((item) => item === view) ?? 'For You';
  const [current, setCurrent] = useState<(typeof views)[number]>(initial);
  useEffect(() => {
    setCurrent(initial);
  }, [initial]);

  const channels = useChannels();
  const section = current === 'Latest' || current === 'Sources' ? 'Explore' : current;
  const [refreshing, setRefreshing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [revision, setRevision] = useState(0);
  async function reread() {
    if (!online || refreshing) return;
    setRefreshing(true);
    try {
      if (current === 'For You') await client.request('/radar/refresh', { method: 'POST' });
    } catch {
      /* Always reload stored articles, even if requesting ranking failed. */
    } finally {
      channels.retry();
      setRevision((value) => value + 1);
      setRefreshing(false);
    }
  }
  return (
    <Screen refreshing={refreshing} onRefresh={reread}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4, gap: 6 }}>
        <View style={{ flex: 1 }}>
          <Brand />
        </View>
        <IconButton plain label="Open Voice Mode" icon={AudioLines} onPress={() => router.push('/voice')} />
        <IconButton plain label="Notifications" icon={Bell} onPress={() => router.push('/notifications')} />
      </View>
      <PageHeading
        title="Radar"
        action={<IconButton plain icon={Search} label="Search topics" onPress={() => setCurrent('Explore')} />}
      />
      <Segments
        compact
        values={sections}
        current={section}
        onChange={(value) => {
          setCurrent(value);
          setSearching(false);
        }}
      />
      <View key={revision}>
        {current === 'Latest' && <LatestArticles />}
        {current === 'Sources' && <DiscoverySources />}
        {current === 'For You' && (
          <>
            <ForYou channels={channels} explore={() => setCurrent('Explore')} />
          </>
        )}
        {current === 'Following' && <Following channels={channels} explore={() => setCurrent('Explore')} />}
        {current === 'Explore' && <Explore channels={channels} onSearch={setSearching} />}
        {current === 'Saved' && <SavedArticles />}
      </View>
      {section === 'Explore' && (!searching || current !== 'Explore') && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {(['Explore', 'Latest', 'Sources'] as const).map((name) => (
            <Button
              key={name}
              label={name === 'Explore' ? 'Topics' : name}
              selected={name === current}
              kind={name === current ? 'outline' : 'quiet'}
              onPress={() => setCurrent(name)}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}

export function Article() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CollectedArticle id={typeof id === 'string' ? id : ''} />;
}
