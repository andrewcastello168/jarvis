import { useFocusEffect, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Check, Radio, X } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Field, LoadingView, Notice, Option, PageHeading, Row, Screen, SectionHeading, StateView } from '../ui';
import { useAiResource } from './ai';
import { ArticleRow, DataError, type Article, type Page } from './discovery';

import { interestSelection, type InterestOption } from '../topic-batches';

export type Recommendations = { recommended: InterestOption[]; other: InterestOption[] };
export type Channel = { id: string; topicId: string; name: string; description: string; readiness: 'ready' | 'preparing' | 'empty' };
type Validation = { outcome: 'REUSE_EXISTING' | 'VALID_NEW_TOPIC'; selection: InterestOption } |
  { outcome: 'AMBIGUOUS'; choices: string[] } | { outcome: 'PRIVATE_INTEREST' | 'INVALID' | 'UNRESOLVED' };
export const readiness = { ready: 'Updates available', preparing: 'Preparing your updates', empty: 'No updates available yet' };
const key = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
export function TopicChips({ items, selected, select, busy, removing }: {
  items: InterestOption[]; selected: (item: InterestOption) => boolean;
  select: (item: InterestOption) => void; busy?: boolean; removing?: boolean;
}) {
  return <View style={styles.chips}>{items.map(item => {
    const active = selected(item);
    return <Button key={item.id ?? key(item.name)} label={item.name} selected={active} disabled={busy}
      accessibilityLabel={`${removing ? 'Remove' : active ? 'Deselect' : 'Select'} ${item.name}`}
      icon={removing ? X : active ? Check : undefined} style={styles.chip}
      kind={active && !removing ? 'primary' : 'outline'} onPress={() => select(item)} />;
  })}</View>;
}

export function ChannelPicker({ recommendations, selected, select, busy, children, validating }: {
  recommendations?: Recommendations; selected: (item: InterestOption) => boolean;
  select: (item: InterestOption) => void; busy?: boolean; children?: ReactNode; validating?: (value: boolean) => void;
}) {
  const { client, online } = useJarvis();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; topics: InterestOption[]; failed?: boolean }>();
  const [message, setMessage] = useState('');
  const [choices, setChoices] = useState<string[]>([]);
  const action = useAction();
  const term = query.trim();
  useEffect(() => { validating?.(action.busy); }, [validating, action.busy]);
  useEffect(() => {
    if (term.length < 2 || !online) return;
    let active = true;
    const timer = setTimeout(() => {
      void client.request<InterestOption[]>(`/channels/search?q=${encodeURIComponent(term)}`).then(topics => {
        if (active) setResult({ query: term, topics });
      }, () => {
        if (active) setResult({ query: term, topics: [], failed: true });
      });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [client, online, term]);

  const change = (value: string) => {
    setQuery(value);
    setResult(undefined);
    setMessage('');
    setChoices([]);
  };
  const searching = term.length > 1 && online && result?.query !== term;
  const hits = result?.query === term ? result.topics : [];
  const reading = busy || action.busy;
  const add = (name: string) => action.run(async () => {
    setMessage('');
    setChoices([]);
    const outcome = await client.request<Validation>('/channels/validate', { method: 'POST', body: { name } });
    if ('selection' in outcome) {
      if (!selected(outcome.selection)) select(outcome.selection);
      change('');
      return;
    }
    if (outcome.outcome === 'AMBIGUOUS') {
      setMessage('Which topic do you mean?');
      setChoices(outcome.choices);
    } else setMessage(outcome.outcome === 'PRIVATE_INTEREST'
      ? 'Personal details stay private. Try a public subject you’d like to follow.' : outcome.outcome === 'UNRESOLVED' ? 'Couldn’t verify this topic. Try a public subject or a different spelling.' : 'Try entering a clearer topic.');
  });

  const topics = (items: InterestOption[]) => items.map(item => {
    const following = selected(item);
    return <Row key={item.id ?? key(item.name)} title={item.name}
      trailing={<Button label={following ? 'Following' : 'Follow'} accessibilityLabel={`${following ? 'Unfollow' : 'Follow'} ${item.name}`}
        selected={following} kind={following ? 'outline' : 'quiet'} disabled={reading || !online} onPress={() => select(item)} />} />;
  });

  return <View style={styles.stack}>
    <Field label="Search or add a topic" value={query}
      after={query ? <Button label="Clear" kind="quiet" onPress={() => change('')} /> : undefined} maxLength={80} editable={!action.busy && !busy} onChangeText={change} returnKeyType="search" />
    {!online && <Notice text="Reconnect to search and follow channels." />}
    {searching && <Copy tone="muted">Searching interests…</Copy>}
    {!!term && result?.query === term && result.failed && <Notice text="Search is unavailable. Try again shortly." />}
    {!!term && (children ? <TopicChips items={hits} selected={selected} busy={reading || !online}
      select={item => { select(item); change(''); }} /> : topics(hits))}
    {!term && children}
    {term.length > 1 && !searching && !hits.some(item => item.exact || key(item.name) === key(term)) &&
      <Button label={action.busy ? 'Checking topic…' : 'Add topic'} kind="outline" disabled={reading || !online} onPress={() => add(term)} />}
    {!!message && <Notice text={message} />}
    {choices.map(choice => <Button key={choice} label={choice} kind="outline" disabled={reading || !online} onPress={() => add(choice)} />)}
    {!!action.error && <Notice danger text={action.error} />}
    {!term && recommendations && <>
      {recommendations.recommended.length > 0 && <View>
        <SectionHeading title="Recommended for you" />
        {topics(recommendations.recommended)}
      </View>}
      {recommendations.other.length > 0 && <View>
        <SectionHeading title="Other interests" />
        {topics(recommendations.other)}
      </View>}
    </>}
  </View>;
}

export function useChannels() {
  const { client } = useJarvis();
  return useAiResource(useCallback(() => client.request<Channel[]>('/channels'), [client]));
}

// Only refresh visible, pending channels. The server owns all collection work.
export function usePreparingUpdates(preparing: boolean, refresh: () => void) {
  const { online } = useJarvis();
  useFocusEffect(useCallback(() => {
    if (!online || !preparing) return;
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [online, preparing, refresh]));
}

export function Following({ explore, channels }: { channels: ReturnType<typeof useChannels>; explore: () => void }) {
  const router = useRouter();
  const { client, online } = useJarvis();
  const action = useAction();
  usePreparingUpdates(!!channels.data?.some(row => row.readiness === 'preparing'), channels.retry);
  if (channels.error) return <DataError message={channels.error} retry={channels.retry} />;
  if (!channels.data) return <LoadingView />;
  return <View style={styles.stack}>
    {!!channels.data.length && <SectionHeading title={channels.data.length + ' followed topics'} action="Find topics" onPress={explore} />}
    {!channels.data.length && <StateView icon={Radio} title="Find a channel to follow"
      description="Choose the topics you want updates about." action="Explore interests" onPress={explore} />}
    {channels.data.map(channel => <View key={channel.id} style={styles.channelRow}>
      <View style={styles.channelLink}><Row title={channel.name} subtitle={readiness[channel.readiness]} icon={Radio}
        onPress={() => router.push({ pathname: '/channel/[id]', params: { id: channel.id } })} /></View>
      <Button label="Unfollow" kind="quiet" accessibilityLabel={`Unfollow ${channel.name}`}
        disabled={!online || action.busy} onPress={() => action.run(async () => {
          await client.request(`/channels/${channel.id}`, { method: 'DELETE' });
          channels.retry();
        })} />
    </View>)}
    {!!action.error && <Notice danger text={action.error} />}
  </View>;
}

export function Explore({ channels }: { channels: ReturnType<typeof useChannels> }) {
  const { client, online, account } = useJarvis();
  const [updated, setUpdated] = useState<Recommendations>();
  const action = useAction();
  const catalog = useAiResource(useCallback(() => client.request<Recommendations>('/channels/recommendations'), [client]));
  const followed = (item: InterestOption) => channels.data?.find(row => row.topicId === item.id || key(row.name) === key(item.name));
  function select(item: InterestOption) {
    action.run(async () => {
      const channel = followed(item);
      await client.request(channel ? `/channels/${channel.id}` : '/channels', {
        method: channel ? 'DELETE' : 'POST', body: channel ? undefined : interestSelection(item),
      });
      channels.retry();
    });
  }
  return <View style={styles.stack}>
    {!!action.error && <Notice danger text={action.error} />}
    {!!catalog.error && <DataError message={catalog.error} retry={catalog.retry} />}
    {!!channels.error && <DataError message={channels.error} retry={channels.retry} />}
    <ChannelPicker recommendations={updated ?? catalog.data} selected={item => !!followed(item)} select={select} busy={action.busy || !channels.data} />
    {account?.preferences.privacy.interestAiConsent && <Button label="Refresh recommendations" kind="outline" disabled={!online || action.busy}
      onPress={() => action.run(async () => setUpdated(await client.request<Recommendations>('/channels/recommendations', { method: 'POST' })))} />}
    {!catalog.data && !catalog.error && <LoadingView />}
  </View>;
}

function ChannelDetails({ channel }: { channel: Channel }) {
  const { client } = useJarvis();
  const [offset, setOffset] = useState(0);
  const articles = useAiResource(useCallback(() => client.request<Page<Article>>(
    `/channels/${channel.id}/articles?limit=12&offset=${offset}`), [client, channel.id, offset]));
  return <View style={styles.stack}>
    <Copy tone="muted">{readiness[articles.data?.items.length ? 'ready' : channel.readiness]}</Copy>
    {!!channel.description && <Copy>{channel.description}</Copy>}
    {articles.error ? <DataError message={articles.error} retry={articles.retry} /> : !articles.data ? <LoadingView /> :
      articles.data.items.map(article => <ArticleRow key={article.id} article={article} />)}
    {offset > 0 && <Button label="Previous articles" kind="quiet" onPress={() => setOffset(offset - 12)} />}
    {articles.data?.hasMore && <Button label="More articles" kind="quiet" onPress={() => setOffset(offset + 12)} />}
  </View>;
}

export function ChannelScreen({ id }: { id: string }) {
  const { client } = useJarvis();
  const channel = useAiResource(useCallback(() => client.request<Channel>(`/channels/${encodeURIComponent(id)}`), [client, id]));
  usePreparingUpdates(channel.data?.readiness === 'preparing', channel.retry);
  return <Screen full>
    <PageHeading title={channel.data?.id === id ? channel.data.name : 'Channel'} back={<BackButton fallback="/radar" />} />
    {channel.error ? <DataError message={channel.error} retry={channel.retry} /> :
      channel.data?.id === id ? <ChannelDetails key={id + channel.data.readiness} channel={channel.data} /> : <LoadingView />}
  </Screen>;
}

export function MyInterests() {
  const channels = useChannels();
  const [explore, setExplore] = useState(false);
  return <Screen full>
    <PageHeading title="My Interests" back={<BackButton fallback="/personal" />} />
    <View style={styles.views}>
      <Option label="Following" selected={!explore} onPress={() => setExplore(false)} />
      <Option label="Explore" selected={explore} onPress={() => setExplore(true)} />
    </View>
    {explore ? <Explore channels={channels} /> : <Following channels={channels} explore={() => setExplore(true)} />}
  </Screen>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: 24, maxWidth: '100%', paddingHorizontal: 12 },
  channelRow: { flexDirection: 'row', alignItems: 'center' }, channelLink: { flex: 1, minWidth: 0 }, stack: { gap: space.md }, views: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md } });
