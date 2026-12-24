import Svg, { Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { ArrowUpRight, CircleAlert, Radio, Sparkles } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import {
  BackButton,
  Button,
  Copy,
  Display,
  ExternalButton, Field,
  Label,
  LoadingView,
  Notice,
  Screen,
  StateView,
  Tag,
} from '../ui';
import { useAiResource } from './ai';
import { ArticleFeedback } from './radar-feedback';

type Attribution = { id: string; name: string; website: string | null };
export type Article = {
  id: string;
  thumbnail?: string;
  title: string;
  excerpt: string;
  author: string | null;
  url: string | null;
  topics: string[];
  publishedAt: string | null;
  fetchedAt: string;
  source?: Attribution;
  attributions: Attribution[];
};
type ArticleDetail = Article & {
  canSummarize?: boolean;
  canClassify?: boolean;
  content: string | null;
  language: string | null;
};
type Source = Attribution & {
  description: string;
  topics: string[];
  language: string | null;
  state: 'available' | 'pending' | 'delayed' | 'disabled';
  updatedAt: string | null;
};
export type Page<T> = { items: T[]; hasMore: boolean };
const sourceState = {
  available: 'Available',
  pending: 'Awaiting first update',
  delayed: 'Update delayed',
  disabled: 'Paused',
} as const;
const perPage = 24;

function useDate() {
  const { prefs } = useJarvis();
  return (value: string, time = false) =>
    new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      ...(time && { hour: 'numeric', minute: '2-digit' }),
      timeZone: prefs.profile.timezone,
    }).format(new Date(value));
}

export function DataError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <View style={styles.stack}>
      <Notice danger text={message} />
      <Button label="Try again" kind="outline" onPress={retry} />
    </View>
  );
}

export function ArticleRow({ article }: { article: Article }) {
  const router = useRouter();
  const date = useDate();
  const byline = [article.source?.name, article.publishedAt ? date(article.publishedAt) : null]
    .filter(Boolean)
    .join(' · ');
  const { colors } = useJarvis();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/article/[id]', params: { id: article.id } })}
      style={{
        gap: 5,
        minHeight: 60,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderColor: colors.border,
        paddingVertical: 18,
      }}
    >
      {!!byline && (
        <Copy tone="muted" style={{ fontSize: 12 }}>
          {byline}
        </Copy>
      )}
      <Copy weight="bold" style={{ fontSize: 17, lineHeight: 24 }}>
        {article.title}
      </Copy>
    </Pressable>
  );
}

export function ArticleCover({ article, reader = false }: { article: Article; reader?: boolean }) {
  const [failed, setFailed] = useState('');
  const { colors } = useJarvis();
  const router = useRouter();
  if (reader && (!article.thumbnail || article.thumbnail === failed)) return null;
  return (
    <Pressable
      disabled={reader}
      accessible={!reader}
      accessibilityRole={reader ? undefined : 'button'}
      accessibilityLabel={reader ? undefined : 'Open ' + article.title}
      onPress={() => router.push({ pathname: '/article/[id]', params: { id: article.id } })}
      style={{
        width: '100%',
        aspectRatio: 2.35,
        marginBottom: reader ? space.xl : 0,
        overflow: 'hidden',
        borderRadius: 16,
        backgroundColor: colors.accentWash,
      }}
    >
      {article.thumbnail && article.thumbnail !== failed ? (
        <Image
          source={{ uri: article.thumbnail }}
          resizeMode="cover"
          style={StyleSheet.absoluteFill}
          onError={() => setFailed(article.thumbnail!)}
        />
      ) : (
        <Svg width="100%" height="100%" viewBox="0 0 350 150" preserveAspectRatio="none">
          {Array.from({ length: 42 }, (_, i) => (
            <Path
              key={i}
              d={
                'M-5 ' +
                (54 + i * 2.3) +
                ' C 82 ' +
                (-70 + i * 5.6) +
                ' 225 ' +
                (224 - i * 4.9) +
                ' 356 ' +
                (32 + i * 1.7)
              }
              fill="none"
              stroke={colors.accent}
              strokeWidth={0.65}
              opacity={0.56}
            />
          ))}
        </Svg>
      )}
    </Pressable>
  );
}

export function LatestArticles({ compact = false }: { compact?: boolean }) {
  const [text,setText]=useState('');
  const [query,setQuery]=useState('');
  useEffect(()=>{
    const timer=setTimeout(()=>setQuery(text.trim()),300);
    return ()=>clearTimeout(timer);
  },[text]);
  return <>
    {!compact && <Field label="Search articles" placeholder="Title, topic or keyword" value={text} onChangeText={setText} maxLength={100} />}
    <ArticleResults key={query} query={query} compact={compact}/>
  </>;
}

function ArticleResults({compact,query}:{compact:boolean;query:string}) {
  const { client, colors } = useJarvis();
  const router = useRouter();
  const [offset, setOffset] = useState(0);
  const size = compact ? 2 : perPage;
  const result = useAiResource(
    useCallback(
      () => client.request<Page<Article>>(`/discovery/articles?limit=${size}&offset=${offset}` + (query?'&q='+encodeURIComponent(query):'')),
      [client, offset, size,query],
    ),
  );
  const items = result.data?.items;
  const featured = !compact && offset === 0 ? items?.[0] : undefined;
  if (result.error) return <DataError message={result.error} retry={result.retry} />;
  if (!items) return <LoadingView />;
  if (query && !items.length && !offset) return <Copy tone="muted">No articles match this search.</Copy>;
  if (!items.length && !offset)
    return compact ? (
      <Copy tone="muted" style={{ marginTop: space.sm }}>
        Collected articles will appear here after the first successful poll.
      </Copy>
    ) : (
      <StateView
        icon={Radio}
        title="No articles yet."
        description="Public articles will appear here after a source is polled."
      />
    );
  return (
    <>
      {featured && (
        <View style={[styles.feature, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Label accent>{featured.source?.name ?? 'Public feed'}</Label>
          <Display size={37}>{featured.title}</Display>
          {!!featured.excerpt && (
            <Copy tone="muted" numberOfLines={3}>
              {featured.excerpt}
            </Copy>
          )}
          <Button
            label="Read article"
            kind="quiet"
            icon={ArrowUpRight}
            onPress={() => router.push({ pathname: '/article/[id]', params: { id: featured.id } })}
          />
        </View>
      )}
      {(featured ? items.slice(1) : items).map((item) => (
        <ArticleRow key={item.id} article={item} />
      ))}
      {!!offset && (
        <Button kind="quiet" label="Previous articles" onPress={() => setOffset((page) => Math.max(0, page - size))} />
      )}
      {!compact && result.data?.hasMore && (
        <Button kind="quiet" label="Earlier articles" onPress={() => setOffset((page) => page + size)} />
      )}
    </>
  );
}

export function DiscoverySources() {
  const { client, colors } = useJarvis();
  const [offset, setOffset] = useState(0);
  const date = useDate();
  const result = useAiResource(
    useCallback(
      () => client.request<Page<Source>>(`/discovery/sources?limit=${perPage}&offset=${offset}`),
      [client, offset],
    ),
  );
  if (result.error) return <DataError message={result.error} retry={result.retry} />;
  if (!result.data) return <LoadingView />;
  if (!result.data.items.length && !offset)
    return (
      <StateView
        icon={Radio}
        title="No sources configured."
        description="Sources appear here after an operator validates and registers them."
      />
    );
  return (
    <>
      {result.data.items.map((source) => {
        return (
          <View key={source.id} style={[styles.source, { borderColor: colors.border }]}>
            <View style={styles.sourceHeading}>
              <Radio color={colors.accent} size={17} strokeWidth={1.65} />
              <Display size={29} style={styles.sourceTitle}>
                {source.name}
              </Display>
            </View>
            {!!source.description && (
              <Copy tone="muted" numberOfLines={2}>
                {source.description}
              </Copy>
            )}
            {!!source.topics.length && (
              <Copy tone="muted" style={styles.topics}>
                {source.topics.join(' · ')}
              </Copy>
            )}
            <View style={styles.sourceMeta}>
              <Tag>{sourceState[source.state]}</Tag>
              <Copy tone="muted" style={{ fontSize: 12 }}>
                {source.updatedAt ? `Last updated ${date(source.updatedAt, true)}` : 'No successful update yet'}
              </Copy>
            </View>
          </View>
        );
      })}
      {!!offset && (
        <Button
          kind="quiet"
          label="Previous sources"
          onPress={() => setOffset((page) => Math.max(0, page - perPage))}
        />
      )}
      {result.data.hasMore && (
        <Button kind="quiet" label="More sources" onPress={() => setOffset((page) => page + perPage)} />
      )}
    </>
  );
}

export function CollectedArticle({ id }: { id: string }) {
  const router = useRouter();
  const { client, colors } = useJarvis();
  const date = useDate();
  const action = useAction();
  const [summary, setSummary] = useState('');
  const classify = useAction();
  const [topics, setTopics] = useState<string[]>();
  const result = useAiResource(
    useCallback(() => client.request<ArticleDetail>(`/discovery/articles/${encodeURIComponent(id)}`), [client, id]),
  );
  const article = result.data?.id === id ? result.data : undefined;
  return (
    <Screen full header={
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: space.sm }}>
        <BackButton fallback="/radar" />
        <Copy weight="bold" style={{ fontSize: 18, lineHeight: 26 }}>Reader</Copy>
        <View style={{ width: 44 }} />
      </View>
    }>
      {article ? (
        <>
          <ArticleCover reader article={article} />
          <View style={{ gap: space.lg }}>
            <View style={styles.sourceMeta}>
              <Tag>{article.source?.name ?? 'Public feed'}</Tag>
              <Copy tone="muted" style={{ fontSize: 12 }}>
                {[
                  article.author,
                  article.publishedAt ? date(article.publishedAt) : `Collected ${date(article.fetchedAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Copy>
            </View>
            <Display size={39}>{article.title}</Display>
            {!!article.topics.length && (
              <Copy tone="muted" style={styles.topics}>
                {article.topics.join(' · ')}
              </Copy>
            )}
            <View style={[styles.excerpt, { borderColor: colors.border }]}>
              <Label accent>{article.content ? 'FROM THE FEED' : 'PUBLISHER EXCERPT'}</Label>
              <Copy selectable style={{ fontSize: 16, lineHeight: 26 }}>{article.content || article.excerpt || 'This feed did not provide an excerpt.'}</Copy>
            </View>
            {article.canSummarize && !summary && (
              <Button
                kind="outline"
                icon={Sparkles}
                label={action.busy ? 'Summarizing…' : 'Summarize article'}
                disabled={action.busy}
                onPress={() =>
                  action.run(async () => {
                    const result = await client.request<{ summary: string }>('/discovery/articles/' + id + '/summary', {
                      method: 'POST',
                    });
                    setSummary(result.summary);
                  })
                }
              />
            )}
            {!!action.error && <Notice danger text={action.error} />}
            {!!summary && (
              <View style={{ gap: 8 }}>
                <Label>AI-selected passages</Label>
                <Copy selectable>{summary}</Copy>
              </View>
            )}
            {article.url && (
              <ExternalButton
                label={article.source ? `Read at ${article.source.name}` : 'Open publisher article'}
                url={article.url}
              />
            )}
            {article.canClassify && !topics && (
              <Button
                kind="quiet"
                label={classify.busy ? 'Finding topics…' : 'Find related topics'}
                disabled={classify.busy}
                onPress={() =>
                  classify.run(async () => {
                    const data = await client.request<{ topics: string[] }>('/discovery/articles/' + id + '/classify', {
                      method: 'POST',
                    });
                    setTopics(data.topics);
                  })
                }
              />
            )}
            {!!classify.error && <Notice danger text={classify.error} />}
            {topics && (
              <Copy tone="muted">
                {topics.length ? 'Related topics · ' + topics.join(' · ') : 'No matching source topics.'}
              </Copy>
            )}
            <View style={[styles.excerpt, { borderColor: colors.border }]}>
              <ArticleFeedback id={id} />
            </View>
            {article.attributions.length > 1 && (
              <Copy tone="muted">
                Also listed by{' '}
                {article.attributions
                  .filter((source) => source.id !== article.source?.id)
                  .map((source) => source.name)
                  .join(', ')}
                .
              </Copy>
            )}
          </View>
        </>
      ) : (
        <>
          {result.error ? <DataError message={result.error} retry={result.retry} /> : <LoadingView />}
          {result.error && (
            <Button label="Back to Radar" kind="quiet" icon={CircleAlert} onPress={() => router.replace('/radar')} />
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  feature: {
    borderWidth: 1,
    borderRadius: 19,
    padding: space.md,
    gap: space.sm,
    marginTop: space.md,
    marginBottom: space.sm,
  },
  stack: { gap: space.md },
  source: { gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: space.md },
  sourceTitle: { flex: 1, minWidth: 0 },
  sourceHeading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  sourceMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  topics: { fontSize: 13, lineHeight: 20 },
  excerpt: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.xl, gap: space.md },
});
