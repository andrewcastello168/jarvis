import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ArrowUpRight, CircleAlert, Radio } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Display, ExternalButton, Label, LoadingView, Notice, PageHeading, Row, Screen, StateView, Tag } from '../ui';
import { useAiResource } from './ai';
import { ArticleFeedback } from './radar-feedback';
import type { Watchlist } from './radar-personal';

type Attribution = { id: string; name: string; website: string | null };
export type Article = {
  id: string; title: string; excerpt: string; author: string | null; url: string | null; topics: string[];
  publishedAt: string | null; fetchedAt: string; source?: Attribution; attributions: Attribution[];
};
type ArticleDetail = Article & { content: string | null; language: string | null };
type Source = Attribution & {
  description: string; topics: string[]; language: string | null;
  state: 'available' | 'pending' | 'delayed' | 'disabled'; updatedAt: string | null;
};
export type Page<T> = { items: T[]; hasMore: boolean };
const sourceState = { available: 'Available', pending: 'Awaiting first update', delayed: 'Update delayed', disabled: 'Paused' } as const;
const perPage = 24;

function useDate() {
  const { prefs } = useJarvis();
  return (value: string, time = false) => new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', ...(time && { hour: 'numeric', minute: '2-digit' }), timeZone: prefs.profile.timezone,
  }).format(new Date(value));
}

export function DataError({ message, retry }: { message: string; retry: () => void }) {
  return <View style={styles.stack}>
    <Notice danger text={message} />
    <Button label="Try again" kind="outline" onPress={retry} />
  </View>;
}

export function ArticleRow({ article }: { article: Article }) {
  const router = useRouter();
  const date = useDate();
  const byline = [article.source?.name, article.publishedAt ? date(article.publishedAt) : null].filter(Boolean).join(' · ');
  return <Row icon={Radio} title={article.title} subtitle={byline || undefined} onPress={() =>
    router.push({ pathname: '/article/[id]', params: { id: article.id } })} />;
}

export function LatestArticles({ compact = false }: { compact?: boolean }) {
  const { client, colors } = useJarvis();
  const router = useRouter();
  const [offset, setOffset] = useState(0);
  const size = compact ? 2 : perPage;
  const result = useAiResource(useCallback(() => client.request<Page<Article>>(`/discovery/articles?limit=${size}&offset=${offset}`), [client, offset, size]));
  const items = result.data?.items;
  const featured = !compact && offset === 0 ? items?.[0] : undefined;
  if (result.error) return <DataError message={result.error} retry={result.retry} />;
  if (!items) return <LoadingView />;
  if (!items.length && !offset) return compact
    ? <Copy tone="muted" style={{ marginTop: space.sm }}>Collected articles will appear here after the first successful poll.</Copy>
    : <StateView icon={Radio} title="No articles yet." description="Public articles will appear here after a source is polled." />;
  return <>
    {featured && <View style={[styles.feature, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Label accent>{featured.source?.name ?? 'Public feed'}</Label>
      <Display size={37}>{featured.title}</Display>
      {!!featured.excerpt && <Copy tone="muted" numberOfLines={3}>{featured.excerpt}</Copy>}
      <Button label="Read article" kind="quiet" icon={ArrowUpRight} onPress={() =>
        router.push({ pathname: '/article/[id]', params: { id: featured.id } })} />
    </View>}
    {(featured ? items.slice(1) : items).map(item => <ArticleRow key={item.id} article={item} />)}
    {!!offset && <Button kind="quiet" label="Previous articles" onPress={() => setOffset(page => Math.max(0, page - size))} />}
    {!compact && result.data?.hasMore && <Button kind="quiet" label="Earlier articles" onPress={() => setOffset(page => page + size)} />}
  </>;
}

export function DiscoverySources() {
  const { client, colors, online } = useJarvis();
  const action = useAction();
  const subs = useAiResource(useCallback(() => client.request<Watchlist[]>('/radar/watchlists'), [client]));
  const [offset, setOffset] = useState(0);
  const date = useDate();
  const result = useAiResource(useCallback(() => client.request<Page<Source>>(`/discovery/sources?limit=${perPage}&offset=${offset}`), [client, offset]));
  if (result.error) return <DataError message={result.error} retry={result.retry} />;
  if (!result.data) return <LoadingView />;
  if (!result.data.items.length && !offset) return <StateView icon={Radio} title="No sources configured."
    description="Sources appear here after an operator validates and registers them." />;
  return <>
    {!!action.error && <Notice danger text={action.error} />}
    {result.data.items.map(source => {
      const subscription = subs.data?.find(item => item.sourceId === source.id);
      return <View key={source.id} style={[styles.source, { borderColor: colors.border }]}>
      <View style={styles.sourceHeading}>
        <Radio color={colors.accent} size={17} strokeWidth={1.65} />
        <Display size={29} style={styles.sourceTitle}>{source.name}</Display>
      </View>
      {!!source.description && <Copy tone="muted" numberOfLines={2}>{source.description}</Copy>}
      {!!source.topics.length && <Copy tone="muted" style={styles.topics}>{source.topics.join(' · ')}</Copy>}
      <View style={styles.sourceMeta}>
        <Tag>{sourceState[source.state]}</Tag>
        <Copy tone="muted" style={{ fontSize: 12 }}>{source.updatedAt ? `Last updated ${date(source.updatedAt, true)}` : 'No successful update yet'}</Copy>
      </View>
      {subs.data && <Button label={subscription ? 'Unfollow source' : 'Follow source'} kind="quiet" disabled={action.busy || !online}
        onPress={() => action.run(async () => {
          await client.request(subscription ? `/radar/watchlists/${subscription.id}` : '/radar/watchlists',
            { method: subscription ? 'DELETE' : 'POST', body: subscription ? undefined : { sourceId: source.id } });
          subs.retry();
        })} />}
    </View>;
    })}
    {!!offset && <Button kind="quiet" label="Previous sources" onPress={() => setOffset(page => Math.max(0, page - perPage))} />}
    {result.data.hasMore && <Button kind="quiet" label="More sources" onPress={() => setOffset(page => page + perPage)} />}
  </>;
}

export function CollectedArticle({ id }: { id: string }) {
  const router = useRouter();
  const { client, colors } = useJarvis();
  const date = useDate();
  const result = useAiResource(useCallback(() => client.request<ArticleDetail>(`/discovery/articles/${encodeURIComponent(id)}`), [client, id]));
  const article = result.data?.id === id ? result.data : undefined;
  return <Screen full>
    {article ? <>
      <PageHeading title={article.title} back={<BackButton fallback="/radar" />} />
      <View style={styles.stack}>
        <View style={styles.sourceMeta}>
          <Tag>{article.source?.name ?? 'Public feed'}</Tag>
          <Copy tone="muted" style={{ fontSize: 12 }}>
            {[article.author, article.publishedAt ? date(article.publishedAt) : `Collected ${date(article.fetchedAt)}`].filter(Boolean).join(' · ')}
          </Copy>
        </View>
        {!!article.topics.length && <Copy tone="muted" style={styles.topics}>{article.topics.join(' · ')}</Copy>}
        <View style={[styles.excerpt, { borderColor: colors.border }]}>
          <Label accent>{article.content ? 'FROM THE FEED' : 'PUBLISHER EXCERPT'}</Label>
          <Copy selectable>{article.content || article.excerpt || 'This feed did not provide an excerpt.'}</Copy>
        </View>
        {article.url && <ExternalButton label={article.source ? `Read at ${article.source.name}` : 'Open publisher article'} url={article.url} />}
        <ArticleFeedback id={id} />
        {article.attributions.length > 1 && <Copy tone="muted">
          Also listed by {article.attributions.filter(source => source.id !== article.source?.id).map(source => source.name).join(', ')}.
        </Copy>}
      </View>
    </> : <>
      <PageHeading title="Collected article" back={<BackButton fallback="/radar" />} />
      {result.error ? <DataError message={result.error} retry={result.retry} /> : <LoadingView />}
      {result.error && <Button label="Back to Radar" kind="quiet" icon={CircleAlert} onPress={() => router.replace('/radar')} />}
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  feature: { borderWidth: 1, borderRadius: 19, padding: space.md, gap: space.sm, marginTop: space.md, marginBottom: space.sm },
  stack: { gap: space.md },
  source: { gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: space.md },
  sourceTitle: { flex: 1, minWidth: 0 },
  sourceHeading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  sourceMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  topics: { textTransform: 'capitalize', fontSize: 12 },
  excerpt: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md, gap: space.sm },
});
