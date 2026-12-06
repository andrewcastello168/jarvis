import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Bookmark, ListFilter, Plus, Radio, Sparkles } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Display, Field, Label, LoadingView, Notice, Option, Row, SectionHeading, StateView, Tag } from '../ui';
import { useAiResource } from './ai';
import { TopicDiscovery, TopicSuggestions } from './topic-discovery';
import { ArticleRow, DataError, type Article, type Page } from './discovery';

type Recommendation = { score: number; explanation: string; recommendationType: 'direct' | 'related' | 'exploration'; method: 'ai' | 'mock' | 'heuristic'; seenAt: string | null };
export type FeedArticle = Article & { relevance: Recommendation };
type Status = {
  personalized: boolean; consent: boolean; scoringAvailable: boolean; schedulerEnabled: boolean;
  running: boolean; queued: boolean; lastOutcome: string | null; lastRankedAt: string | null; nextRefreshAt: string | null;
};
export type Watchlist = { id: string; topic: string | null; sourceId: string | null; sourceName: string | null; priority: number; enabled: boolean; knownTopic?: boolean; hasMappedSources?: boolean };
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

export function ForYou({ latest, watchlist }: { latest: () => void; watchlist: () => void }) {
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
    description="Your watchlist, saved articles, and public collection are available."
    action="Open privacy settings" onPress={() => router.push('/preference/privacy')} />;

  return <View style={styles.stack}>
    <Label accent>YOUR RADAR</Label>
    {status.running || status.queued ? <Notice text={status.running ? 'Updating your recommendations.' : status.schedulerEnabled
      ? 'Your update is queued.' : 'Your update is queued for the next operator ranking cycle.'} /> :
      <Copy tone="muted">{status.consent && status.scoringAvailable ? 'Recommendations from the topics and sources you follow.'
        : 'Ranked locally using your interests, goals, watchlist and feedback.'}</Copy>}
    {!!action.error && <Notice danger text={action.error} />}
    <View style={styles.choices}>
      <Button label="Refresh recommendations" kind="outline" disabled={action.busy || !online || status.running || !!status.nextRefreshAt} onPress={refresh} />
      {status.queued && !status.schedulerEnabled && <Button label="Check for updates" kind="quiet" onPress={() => { refreshStatus(); refreshFeed(); }} />}
    </View>
    {!feed.data.items.length && !feed.offset && <>
      <StateView icon={Sparkles} title="Nothing on your Radar yet."
        description="Follow topics or add interests. Recommendations appear when collected stories match." action="Open watchlist" onPress={watchlist} />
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

export function RadarWatchlist({ sources, watchId }: { sources: () => void; watchId?: string }) {
  const { client, colors, online } = useJarvis();
  const list = useAiResource(useCallback(() => client.request<Watchlist[]>('/radar/watchlists'), [client]));
  const [editor, setEditor] = useState<{ id?: string; topic: string; priority: number; sourceId?: string }>();
  const [selected, setSelected] = useState<Watchlist>();
  const [requested, setRequested] = useState(watchId);
  const [confirm, setConfirm] = useState<string>();
  const action = useAction();
  const mutate = (task: () => Promise<unknown>) => action.run(async () => {
    await task();
    setEditor(undefined);
    setConfirm(undefined);
    list.retry();
  });

  const current = selected ?? list.data?.find(item => item.id === requested);
  if (current) return <WatchArticles key={current.id} item={current} back={() => { setRequested(undefined); setSelected(undefined); }} />;
  return <View style={styles.stack}>
    <SectionHeading title="Your watchlist" action="Browse sources" onPress={sources} />
    <Copy tone="muted">Follow specific topics or publishers. Manage broader interests and goals in Personal.</Copy>
    {!!action.error && <Notice danger text={action.error} />}
    {list.error && <DataError message={list.error} retry={list.retry} />}
    {!list.data && !list.error && <LoadingView />}
    {list.data?.length === 0 && !editor && <StateView icon={ListFilter} title="Start with a topic."
      description="Your watchlist can include topics that have no registered source yet." />}
    {!editor && <Button label="Add topic" icon={Plus} disabled={!online} onPress={() => setEditor({ topic: '', priority: 3 })} />}
    {editor && <View style={[styles.lead, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <SectionHeading title={editor.id ? 'Edit subscription' : 'Follow a topic'} />
      {editor.sourceId ? <Copy tone="muted">{editor.topic}</Copy> : <Field label="Watchlist topic" value={editor.topic}
        onChangeText={topic => setEditor({ ...editor, topic })} placeholder="For example, Photography" maxLength={80} />}
      {!editor.sourceId && <TopicSuggestions input={editor.topic} select={topic => setEditor({ ...editor, topic })} />}
      <Label>PRIORITY</Label>
      <View style={styles.choices}>{[1, 2, 3, 4, 5].map(priority => <Option key={priority} label={`Priority ${priority}`}
        selected={priority === editor.priority} onPress={() => setEditor({ ...editor, priority })} />)}</View>
      <Button label="Save subscription" disabled={!online || !editor.topic.trim() || action.busy} onPress={() => mutate(async () => {
        const item = await client.request<Watchlist>(editor.id ? `/radar/watchlists/${editor.id}` : '/radar/watchlists', { method: editor.id ? 'PATCH' : 'POST',
          body: editor.sourceId ? { priority: editor.priority } : { topic: editor.topic, priority: editor.priority } });
        if (!editor.id) setSelected(item);
      })} />
      <Button label="Cancel" kind="quiet" onPress={() => setEditor(undefined)} />
    </View>}
    {list.data?.map(item => <View key={item.id} style={[styles.row, { borderColor: colors.border }]}>
      <Row icon={item.sourceId ? Radio : ListFilter} title={item.topic ?? item.sourceName ?? 'Source'}
        subtitle={`${item.enabled ? 'Following' : 'Paused'} · Priority ${item.priority}`} onPress={() => setSelected(item)} />
      <View style={styles.choices}>
        <Button label="Edit" kind="quiet" disabled={!online} onPress={() => setEditor({
          id: item.id, topic: item.topic ?? item.sourceName ?? 'Source', priority: item.priority, sourceId: item.sourceId ?? undefined,
        })} />
        <Button label={item.enabled ? 'Pause' : 'Resume'} kind="quiet" disabled={action.busy || !online} onPress={() => mutate(() =>
          client.request(`/radar/watchlists/${item.id}`, { method: 'PATCH', body: { enabled: !item.enabled } }))} />
        <Button label={confirm === item.id ? 'Confirm removal' : 'Remove'} kind="quiet" disabled={action.busy || !online}
          onPress={() => confirm === item.id ? mutate(() => client.request(`/radar/watchlists/${item.id}`, { method: 'DELETE' })) : setConfirm(item.id)} />
      </View>
    </View>)}
  </View>;
}

function WatchArticles({ item, back }: { item: Watchlist; back: () => void }) {
  const page = usePage<Article>(`/radar/watchlists/${item.id}/articles`);
  const discovery = item.topic && <TopicDiscovery id={item.id} label={item.topic} enabled={item.enabled} onArticles={page.retry} />;
  return <View style={styles.stack}>
    <SectionHeading title={item.topic ?? item.sourceName ?? 'Source'} action="All topics" onPress={back} />
    {!item.enabled && <Copy tone="muted">Monitoring is paused. You can still browse collected articles.</Copy>}
    {page.error ? <DataError message={page.error} retry={page.retry} /> : !page.data ? <LoadingView /> : <>
      {!page.data.items.length && !page.offset && <Copy tone="muted">There are no recent articles for this topic yet.</Copy>}
      {page.data.items.map(article => <ArticleRow key={article.id} article={article} />)}
      <Pages offset={page.offset} hasMore={page.data.hasMore} change={page.setOffset} />
    </>}
    {discovery}
  </View>;
}
