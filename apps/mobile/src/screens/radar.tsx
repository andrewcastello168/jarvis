import { useLocalSearchParams, useRouter } from 'expo-router';
import { Bookmark, ListFilter, Radio, Sparkles, ThumbsDown, ThumbsUp } from '../icons';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { discoveries, type Discovery, sources } from '../data';
import { toggleItem, useJarvis } from '../state';
import { CollectedArticle, DiscoverySources, LatestArticles } from './discovery';
import { BackButton, Button, Copy, Display, ExternalButton, IconButton, Label, PageHeading, Screen, Segments, StateView, useTactile } from '../ui';

const views = ['Latest', 'Sources', 'For You', 'Watchlist', 'Saved'] as const;

export function DiscoveryRow({ item, compact = false }: { item: Discovery; compact?: boolean }) {
  const router = useRouter();
  const { colors, prefs, update } = useJarvis();
  const tactile = useTactile();
  const saved = prefs.saved.includes(item.id);
  const source = sources.find(entry => entry.id === item.source);
  return <View style={[styles.discoveryRow, { borderColor: colors.border }]}>
    <Pressable accessibilityRole="link" onPress={() => { tactile(); router.push({ pathname: '/article/[id]', params: { id: item.id } }); }}
      style={({ pressed }) => [styles.storyLink, { opacity: pressed ? 0.72 : 1 }]}>
      {item.image ? <Image accessibilityIgnoresInvertColors source={item.image} style={styles.thumbnail} /> :
        <View style={[styles.thumbnail, styles.placeholder, { backgroundColor: colors.accentWash }]}>
          {item.category === 'DESIGN' ? <Sparkles color={colors.accent} size={21} strokeWidth={1.4} /> : <Radio color={colors.accent} size={21} strokeWidth={1.4} />}
        </View>}
      <View style={styles.storyText}>
        <Label accent>{item.category}</Label>
        <Copy weight="bold" style={{ fontSize: 15, lineHeight: 19 }}>{item.title}</Copy>
        <Copy tone="muted" style={{ fontSize: 11, lineHeight: 16 }}>{compact ? `${item.minutes} min read` : `${source?.name} · ${item.minutes} min`}</Copy>
      </View>
    </Pressable>
    <IconButton icon={Bookmark} label={saved ? `Remove saved article: ${item.title}` : `Save article: ${item.title}`}
      selected={saved} onPress={() => update(current => ({ ...current, saved: toggleItem(current.saved, item.id) }))} />
  </View>;
}

function StoryCover({ image, article = false }: { image: number; article?: boolean }) {
  return <View style={[styles.cover, article && { borderRadius: 16 }]}>
    <Image source={image} resizeMode="cover" style={styles.coverImage} accessibilityIgnoresInvertColors
      accessibilityLabel={article ? 'Fog drifting across forested hills' : undefined} />
  </View>;
}

export function RadarScreen() {
  const [current, setCurrent] = useState<(typeof views)[number]>('Latest');
  return <Screen>
    <PageHeading title="Radar" description="Browse recent articles from public sources." />
    <Segments compact values={views} current={current} onChange={setCurrent} />
    {current === 'Latest' && <>
      <Label accent>LATEST ARTICLES</Label>
      <Copy tone="muted" style={{ marginTop: 4 }}>Sorted by date. The same collection is available to everyone.</Copy>
      <LatestArticles />
    </>}
    {current === 'Sources' && <DiscoverySources />}
    {current === 'For You' && <StateView icon={Sparkles} title="Personal recommendations are coming."
      description="Browse the latest public articles in the meantime." action="See latest articles" onPress={() => setCurrent('Latest')} />}
    {current === 'Watchlist' && <StateView icon={ListFilter} title="Watchlist is coming."
      description="Browse the public source directory while topic subscriptions are in development." action="Browse sources" onPress={() => setCurrent('Sources')} />}
    {current === 'Saved' && <StateView icon={Bookmark} title="Saved articles are coming."
      description="Saving collected stories will be available in a later phase." action="See latest articles" onPress={() => setCurrent('Latest')} />}
  </Screen>;
}

export function Article() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const sample = discoveries.find(item => item.id === id);
  return sample ? <PreviewArticle article={sample} /> : <CollectedArticle id={typeof id === 'string' ? id : ''} />;
}

function PreviewArticle({ article }: { article: Discovery }) {
  const router = useRouter();
  const { colors, prefs, update } = useJarvis();
  const source = sources.find(item => item.id === article.source);
  const saved = prefs.saved.includes(article.id);
  const articleId = article.id;
  const vote = prefs.votes[articleId];
  function setVote(next: 'like' | 'dislike') {
    update(current => ({ ...current, votes: { ...current.votes, [articleId]: current.votes[articleId] === next ? undefined : next } }));
  }

  return <Screen full>
    <View style={styles.articleHeader}>
      <BackButton fallback="/radar" />
      <IconButton icon={Bookmark} label={saved ? 'Remove bookmark' : 'Bookmark article'} selected={saved}
        onPress={() => update(current => ({ ...current, saved: toggleItem(current.saved, article.id) }))} />
    </View>
    <View style={styles.articleTitle}>
      <Label accent>{article.category} · {article.minutes} MIN READ</Label>
      <Display size={50}>{article.title}</Display>
      <Copy tone="muted">{article.excerpt}</Copy>
    </View>
    {article.image && <StoryCover image={article.image} article />}
    <View style={styles.articleBody}>
      <Copy weight="bold">Sample story</Copy>
      <Copy tone="muted">Source reference: {source?.name}. This example is written for the JARVIS preview.</Copy>
      <View style={[styles.relevance, { backgroundColor: colors.accentWash }]}>
        <Label accent>WHY THIS APPEARS</Label>
        <Copy>{article.relevance}</Copy>
      </View>
      {article.paragraphs.map(paragraph => <Copy key={paragraph} style={{ fontSize: 16, lineHeight: 27 }}>{paragraph}</Copy>)}
      {source && <ExternalButton label={`Visit ${source.name}`} url={source.url} />}
      <View style={styles.feedback}>
        <Copy weight="bold" style={{ flex: 1 }}>Was this useful?</Copy>
        <IconButton icon={ThumbsUp} label="Like article" selected={vote === 'like'} onPress={() => setVote('like')} />
        <IconButton icon={ThumbsDown} label="Dislike article" selected={vote === 'dislike'} onPress={() => setVote('dislike')} />
      </View>
      {vote && <Copy accessibilityLiveRegion="polite" tone="muted">Feedback saved on this device.</Copy>}
      <Button label="Back to Radar" kind="quiet" onPress={() => router.replace('/radar')} />
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  discoveryRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  storyLink: { flex: 1, minWidth: 0, minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 12 },
  storyText: { flex: 1, minWidth: 0, gap: 3 },
  thumbnail: { width: 63, height: 59, borderRadius: 10 },
  placeholder: { justifyContent: 'center', alignItems: 'center' },
  cover: { width: '100%', aspectRatio: 2.05, overflow: 'hidden' },
  coverImage: { width: '100%', height: '100%' },
  articleHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  articleTitle: { gap: 10, marginTop: 21, marginBottom: 19 },
  articleBody: { gap: 15, marginTop: 18 },
  relevance: { borderRadius: 13, padding: 13, gap: 5 },
  feedback: { flexDirection: 'row', gap: 8, alignItems: 'center' },
});
