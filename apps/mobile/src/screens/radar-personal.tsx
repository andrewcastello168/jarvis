import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Bookmark, Sparkles } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Display, Label, LoadingView, Notice, SectionHeading, StateView, Tag } from '../ui';
import { useAiResource } from './ai';
import { useChannels, usePreparingUpdates } from './channels';
import { ArticleRow, DataError, type Article, type Page } from './discovery';

type Recommendation = { score: number; explanation: string; recommendationType: 'direct' | 'related' | 'exploration'; method: 'ai' | 'mock' | 'heuristic'; seenAt: string | null };
export type FeedArticle = Article & { relevance: Recommendation };
type Status = {
  personalized: boolean; consent: boolean; scoringAvailable: boolean; schedulerEnabled: boolean;
  running: boolean; queued: boolean; lastOutcome: string | null; lastRankedAt: string | null; nextRefreshAt: string | null;
};
const perPage = 12;
const method = { ai: 'AI-ranked', mock: 'Simulated AI ranking', heuristic: 'Topic match' };
const styles = StyleSheet.create({
  stack: { gap: space.sm }, controls: { marginTop: space.md, gap: space.sm },
  lead: { padding: space.md, borderWidth: 1, borderRadius: 18, gap: space.sm, marginVertical: space.md },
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

function EmptyFeed({ explore, refresh }: { explore: () => void; refresh: () => void }) {
  const { account } = useJarvis();
  const router = useRouter();
  const { data, retry, error } = useChannels();
  const preparing = data?.some(row => row.readiness === 'preparing');
  const needsPermission = data?.length && !preparing && !account?.preferences.privacy.sourceDiscoveryConsent;
  usePreparingUpdates(!!preparing, useCallback(() => { retry(); refresh(); }, [retry, refresh]));
  if (error) return <DataError message={error} retry={retry} />;
  if (!data) return <LoadingView />;
  if (preparing) return <StateView icon={Sparkles} title="Preparing your updates"
    description="Your topics are saved. Stories will appear here as sources are collected."
    action="Check for updates" onPress={() => { retry(); refresh(); }} />;
  if (needsPermission) return <StateView icon={Sparkles} title="Your topics are saved."
    description="No matching stories yet. You can allow JARVIS to find new public sources."
    action="Discovery settings" onPress={() => router.push('/preference/discovery')} />;
  return <StateView icon={Sparkles} title={data.length ? 'No new stories yet.' : 'Choose your first topic.'}
    description={data.length ? 'Your topics are saved. Check back when more stories are available.' : 'Follow topics to see relevant stories here.'}
    action="Explore interests" onPress={explore} />;
}

export function ForYou({ latest, explore }: { latest: () => void; explore: () => void }) {
  const { client, online, colors } = useJarvis();
  const router = useRouter();
  const action = useAction();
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
  const refresh = () => action.run(async () => {
    await client.request('/radar/refresh', { method: 'POST' });
    setPolls(0);
    refreshStatus();
    refreshFeed();
  });

  if (state.error || feed.error) return <DataError message={state.error || feed.error!} retry={() => { refreshStatus(); refreshFeed(); }} />;
  if (!status || !feed.data) return <LoadingView />;
  if (!status.personalized) return <StateView icon={Sparkles} title="Personalization is off."
    description="Your channels, saved articles, and public collection are available."
    action="Open privacy settings" onPress={() => router.push('/preference/privacy')} />;

  return <View style={styles.stack}>
    <Label accent>YOUR RADAR</Label>
    {status.running || status.queued ? <Notice text={status.running ? 'Updating your recommendations.' : status.schedulerEnabled
      ? 'Your update is queued.' : 'Your update is queued for the next operator ranking cycle.'} /> :
      <Copy tone="muted">{status.consent && status.scoringAvailable ? 'Recommendations from the topics and sources you follow.'
        : 'Ranked using your followed channels and feedback.'}</Copy>}
    {!!action.error && <Notice danger text={action.error} />}
    <View style={styles.choices}>
      <Button label="Refresh recommendations" kind="outline" disabled={action.busy || !online || status.running || !!status.nextRefreshAt} onPress={refresh} />
      {status.queued && !status.schedulerEnabled && <Button label="Check for updates" kind="quiet" onPress={() => { refreshStatus(); refreshFeed(); }} />}
    </View>
    {!feed.data.items.length && !feed.offset && <>
      <EmptyFeed explore={explore} refresh={refreshFeed} />
      <Button label="Browse latest articles" kind="quiet" onPress={latest} />
    </>}
    {feed.data.items.map((article, index) => index === 0 && !feed.offset ? (
      <View key={article.id} style={[styles.lead, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Label accent>{article.source?.name ?? 'Public feed'}</Label>
        <Display size={36}>{article.title}</Display>
        <Copy tone="muted" numberOfLines={3}>{article.excerpt || article.relevance.explanation}</Copy>
        <Copy>{article.relevance.explanation}</Copy>
        <Tag>{method[article.relevance.method]}</Tag>
        <Button label="Read recommendation" kind="quiet" onPress={() => router.push({ pathname: '/article/[id]', params: { id: article.id } })} />
      </View>
    ) : <View key={article.id} style={styles.stack}>
      <ArticleRow article={article} />
      <Copy tone="muted" style={{ fontSize: 12 }}>{article.relevance.explanation} · {method[article.relevance.method]}</Copy>
    </View>)}
    <Pages offset={feed.offset} hasMore={feed.data.hasMore} change={feed.setOffset} />
  </View>;
}

export function SavedArticles({ latest }: { latest: () => void }) {
  const saved = usePage<Article>('/radar/saved');
  if (saved.error) return <DataError message={saved.error} retry={saved.retry} />;
  if (!saved.data) return <LoadingView />;
  if (!saved.data.items.length && !saved.offset) return <StateView icon={Bookmark} title="Nothing saved yet."
    description="Bookmark a collected article to keep it here." action="Browse latest articles" onPress={latest} />;
  return <>
    <SectionHeading title="Saved articles" />
    {saved.data.items.map(item => <ArticleRow key={item.id} article={item} />)}
    <Pages offset={saved.offset} hasMore={saved.data.hasMore} change={saved.setOffset} />
  </>;
}
