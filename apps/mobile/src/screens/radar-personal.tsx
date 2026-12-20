import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Bookmark, Sparkles } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { ExternalButton, Button, Copy, Display, IconButton, Label, LoadingView, Notice, SectionHeading, StateView } from '../ui';
import { useAiResource } from './ai';
import { type useChannels, usePreparingUpdates } from './channels';
import { ArticleRow, DataError, type Article, type Page } from './discovery';

type Recommendation = { score: number; explanation: string; recommendationType: 'direct' | 'related' | 'exploration'; method: 'ai' | 'mock' | 'heuristic'; seenAt: string | null };
export type FeedArticle = Article & { bookmarked: boolean; relevance: Recommendation };
type Status = {
  personalized: boolean; consent: boolean; scoringAvailable: boolean; schedulerEnabled: boolean;
  running: boolean; queued: boolean; lastOutcome: string | null; lastRankedAt: string | null; nextRefreshAt: string | null;
};
const perPage = 12;
const styles = StyleSheet.create({
  stack: { gap: space.sm }, controls: { marginTop: space.md, gap: space.sm },
  lead: { padding: space.md, borderWidth: 1, borderRadius: 18, gap: space.sm, marginBottom: space.sm },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: space.sm, gap: space.sm },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});

function usePage<T>(path: string) {
  const { client } = useJarvis();
  const [offset, setOffset] = useState(0);
  const request = useCallback(() => client.request<Page<T>>(`${path}?limit=${perPage}&offset=${offset}`), [client, offset, path]);
  return { ...useAiResource(request), offset, setOffset };
}

function Pages({ offset, hasMore, change }: { offset: number; hasMore?: boolean; change: (value: number) => void }) {
  return <View style={styles.controls}>
    {offset > 0 && <Button label="Previous articles" kind="quiet" onPress={() => change(Math.max(0, offset - perPage))} />}
    {hasMore && <Button label="More articles" kind="quiet" onPress={() => change(offset + perPage)} />}
  </View>;
}

function EmptyFeed({ explore, channels }: { channels: ReturnType<typeof useChannels>; explore: () => void }) {
  const { data, retry, error } = channels;
  if (error) return <DataError message={error} retry={retry} />;
  if (!data) return <LoadingView />;
  if (!data.length) return <StateView icon={Sparkles} title="Choose your first topic."
    description="Follow topics to see relevant stories here." action="Explore topics" onPress={explore} />;
  return <StateView icon={Sparkles} title={data.some(row => row.readiness === 'preparing') ? 'Preparing your updates' : 'No new stories yet'}
    description="Your topics are saved. Relevant articles will appear here automatically." />;
}

function BookmarkButton({ article, saved, refresh }: { article: Article; saved: boolean; refresh: () => void }) {
  const { client, online } = useJarvis();
  const action = useAction();
  return <View>
    <IconButton label={(saved ? 'Remove from saved, ' : 'Save article, ') + article.title} selected={saved}
      filled={saved} disabled={!online || action.busy} icon={Bookmark} onPress={() => action.run(async () => {
        await client.request('/radar/feedback/' + article.id, { method: 'PATCH', body: { bookmarked: !saved } });
        refresh();
      })} />
    {!!action.error && <Copy tone="danger" accessibilityRole="alert">Try again</Copy>}
  </View>;
}

export function ForYou({ explore, channels }: { channels: ReturnType<typeof useChannels>; explore: () => void }) {
  const { client, online, colors } = useJarvis();
  const router = useRouter();
  const [polls, setPolls] = useState(0);
  const state = useAiResource(useCallback(() => client.request<Status>('/radar/status'), [client]));
  const feed = usePage<FeedArticle>('/radar/feed');
  const status = state.data;
  const refreshStatus = state.retry;
  const refreshFeed = feed.retry;
  useEffect(() => {
    if (!status?.schedulerEnabled || !online || !(status.running || status.queued) || polls >= 12) return;
    const timer = setTimeout(() => { setPolls(value => value + 1); refreshStatus(); refreshFeed(); }, 2500);
    return () => clearTimeout(timer);
  }, [status?.schedulerEnabled, status?.running, status?.queued, online, polls, refreshStatus, refreshFeed]);
  const reload = channels.retry;
  const waiting = channels.data?.filter(item => item.readiness !== 'ready').length ?? 0;
  usePreparingUpdates(waiting > 0, useCallback(() => { reload(); refreshFeed(); }, [reload, refreshFeed]));

  if (state.error || feed.error) return <DataError message={state.error || feed.error!} retry={() => { refreshStatus(); refreshFeed(); }} />;
  if (!status || !feed.data) return <LoadingView />;
  if (!status.personalized) return <StateView icon={Sparkles} title="Personalization is off."
    description="Your channels, saved articles, and public collection are available."
    action="Open privacy settings" onPress={() => router.push('/preference/privacy')} />;

  return <View style={styles.stack}>
    {!!feed.data.items.length && <SectionHeading title="Latest for you" />}
    {!feed.data.items.length && !feed.offset && <EmptyFeed channels={channels} explore={explore} />}
    {feed.data.items.map((article, index) => (
      <View key={article.id} style={[styles.lead, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1 }}><Label accent>{article.source?.name ?? 'Public feed'}</Label></View>
          <BookmarkButton article={article} saved={article.bookmarked} refresh={refreshFeed} />
        </View>
        <Display size={index === 0 && !feed.offset ? 34 : 27}>{article.title}</Display>
        {!!article.excerpt && <Copy tone="muted" numberOfLines={3}>{article.excerpt}</Copy>}
        <Copy tone="muted" style={{ fontSize: 12 }}>{[article.topics[0],
          new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            .format(new Date(article.publishedAt ?? article.fetchedAt))].filter(Boolean).join(' · ')}</Copy>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          {article.url && <ExternalButton label="Open original" url={article.url} />}
          <Button label="Read article" accessibilityLabel={'Read ' + article.title} kind="quiet"
            onPress={() => router.push({ pathname: '/article/[id]', params: { id: article.id } })} />
        </View>
      </View>
    ))}
    {!!feed.data.items.length && waiting > 0 && <Notice text={`Preparing ${waiting} more topic${waiting === 1 ? '' : 's'}`} />}
    <Pages offset={feed.offset} hasMore={feed.data.hasMore} change={feed.setOffset} />
  </View>;
}

export function SavedArticles() {
  const saved = usePage<Article>('/radar/saved');
  if (saved.error) return <DataError message={saved.error} retry={saved.retry} />;
  if (!saved.data) return <LoadingView />;
  if (!saved.data.items.length && !saved.offset) return <StateView icon={Bookmark} title="Nothing saved yet."
    description="Bookmark a collected article to keep it here." />;
  return <>
    <SectionHeading title="Saved articles" />
    {saved.data.items.map(item => <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flex: 1 }}><ArticleRow article={item} /></View>
      <BookmarkButton article={item} saved refresh={saved.retry} />
    </View>)}
    <Pages offset={saved.offset} hasMore={saved.data.hasMore} change={saved.setOffset} />
  </>;
}
