import { useRouter } from 'expo-router';
import { ArrowRight, ArrowUpRight, AudioLines, Bell, CalendarClock, ListFilter, Orbit, Puzzle, Radio, Settings2, Sparkles, Target } from '../icons';
import { useCallback } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { formatDay } from '../data';
import { Orb } from '../orb';
import { useJarvis } from '../state';
import { font, space } from '../theme';
import { Copy, Display, IconButton, Label, LoadingView, Row, Rule, Screen, SectionHeading, useTactile } from '../ui';
import { Brand } from './entry';
import { InsightNote, type Notification, useLatestBriefing, useUnread } from './proactive';
import { usePluginCatalog } from './plugins';
import { ArticleRow, DataError, type Page } from './discovery';
import { useAiResource } from './ai';
import type { FeedArticle, Watchlist } from './radar-personal';
import type { TopicStatus } from './topic-discovery';

function BriefingFeature({ title, onPress }: { title: string; onPress: () => void }) {
  const tactile = useTactile();
  const { width } = useWindowDimensions();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Open daily briefing"
      onPress={() => { tactile(); onPress(); }}
      style={({ pressed }) => [styles.briefing, { opacity: pressed ? 0.88 : 1 }]}>
      <View pointerEvents="none" style={[styles.briefingArt, width < 360 && { right: -12 }]}>
        <View style={styles.orbitGuide} />
        <View style={[styles.orbitGuide, { width: 226, height: 226 }]} />
        <Orb size={width < 360 ? 135 : 180} />
      </View>
      <View style={styles.heroTop}>
        <Sparkles size={13} strokeWidth={1.7} color="#D4EEA1" />
        <Text style={styles.heroLabel}>DAILY BRIEFING</Text>
      </View>
      <View style={styles.heroContent}>
        <Text style={[styles.heroTitle, width < 360 && { fontSize: 34, lineHeight: 35 }]}>{title}</Text>
        <View style={styles.heroLink}>
          <Text style={styles.heroLinkText}>Open briefing</Text>
          <ArrowRight size={15} strokeWidth={1.8} color="#D4EEA1" />
        </View>
      </View>
    </Pressable>
  );
}

export function Home() {
  const router = useRouter();
  const { colors, prefs, client, account } = useJarvis();
  const personalization = account?.preferences.privacy.personalization === true;
  const radarAlerts = account?.preferences.notifications.radarAlerts === true;
  const personalInsights = account?.preferences.notifications.personalInsights === true;
  const latest = useLatestBriefing();
  const unread = useUnread();
  const count = unread.data?.count ?? 0;
  const briefing = latest.data?.briefing;
  const previous = latest.data?.previous;
  const insight = personalInsights && personalization ? briefing?.insight ?? latest.data?.insight : null;
  const headline = latest.error ? 'Briefing unavailable.' :
    latest.data?.state === 'ready' ? briefing?.articles.length || briefing?.pluginActivity || insight ? 'Your briefing is ready.' : 'A quiet briefing.' :
      latest.data?.state === 'generating' || latest.data?.state === 'queued' ? 'Briefing in progress.' :
        latest.data?.state === 'failed' ? 'Briefing interrupted.' : 'Today’s briefing.';
  const feed = useAiResource(useCallback(() => personalization
    ? client.request<Page<FeedArticle>>('/radar/feed?limit=3') : Promise.resolve({ items: [], hasMore: false }), [client, personalization]));
  const alerts = useAiResource(useCallback(() => personalization && radarAlerts
    ? client.request<Page<Notification>>('/notifications?kind=radar&unread=true&limit=2')
    : Promise.resolve({ items: [], hasMore: false }), [client, personalization, radarAlerts]));
  const watchlist = useAiResource(useCallback(() => client.request<Watchlist[]>('/radar/watchlists'), [client]));
  const coverage = useAiResource(useCallback(async () => {
    const watches = watchlist.data?.filter(item => item.enabled && item.topic).slice(0, 3) ?? [];
    return Promise.all(watches.map(async item => ({
      item, status: await client.request<TopicStatus>(`/topics/watchlists/${item.id}`),
    })));
  }, [client, watchlist.data]));
  const activeGoal = personalization ? [...(account?.goals ?? [])].filter(goal => goal.status === 'active')
    .sort((a, b) => b.priority - a.priority)[0] : undefined;
  const showBriefing = account?.preferences.notifications.briefing || briefing || latest.error;
  const radarRoute = { pathname: '/radar' as const, params: { view: 'Watchlist' } };
  const tactile = useTactile();
  const { width } = useWindowDimensions();
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en', {
    hour: 'numeric', hourCycle: 'h23', timeZone: prefs.profile.timezone,
  }).format(now));
  const greeting = hour < 12 ? 'Good morning,' : hour < 18 ? 'Good afternoon,' : 'Good evening,';
  const greetingSize = width < 360 ? 51 : 60;
  const connected = usePluginCatalog().data?.filter(item => item.connected) ?? [];
  const links = [
    { title: 'Assistant', icon: Orbit, path: '/assistant' },
    { title: 'Voice Mode', icon: AudioLines, path: '/voice' },
  ] as const;

  return <Screen>
    <View style={styles.topbar}>
      <Brand />
      <View style={styles.topActions}>
        <View>
          <IconButton icon={Bell} label={count ? `Notifications, ${count} unread` : 'Notifications'} onPress={() => router.push('/notifications')} />
          {!!count && <View pointerEvents="none" style={[styles.badge, { backgroundColor: colors.accent }]}>
            <Text style={[styles.badgeText, { color: colors.onAccent }]}>{count > 99 ? '99+' : count}</Text>
          </View>}
        </View>
        <IconButton icon={Settings2} label="Settings" onPress={() => router.push('/settings')} />
      </View>
    </View>
    <View style={styles.intro}>
      <Label>{formatDay(now, prefs.profile.language, prefs.profile.timezone).toLocaleUpperCase()}</Label>
      <View style={styles.greeting}>
        <Display size={greetingSize}>{greeting}</Display>
        <Display size={greetingSize} italic accent>{prefs.profile.name}.</Display>
      </View>
    </View>
    {showBriefing && <BriefingFeature title={headline} onPress={() => router.push('/briefing')} />}
    {previous && <Row icon={CalendarClock} title="Read the last daily briefing" subtitle={previous.localDate}
      onPress={() => router.push({ pathname: '/briefing-detail/[id]', params: { id: previous.id } })} />}
    <View style={styles.shortcuts}>
      {links.map(({ title, icon: Icon, path }) => (
        <Pressable key={path} accessibilityRole="button" accessibilityLabel={title} onPress={() => { tactile(); router.push(path); }}
          style={({ pressed }) => [styles.shortcut, {
            backgroundColor: pressed ? colors.raised : colors.surface, borderColor: colors.border,
          }]}>
          <Icon size={19} strokeWidth={1.7} color={colors.accent} />
          <Copy weight="bold" style={{ flex: 1, fontSize: 13, lineHeight: 17 }}>{title}</Copy>
          <ArrowUpRight size={14} strokeWidth={1.6} color={colors.faint} />
        </Pressable>
      ))}
    </View>
    {personalization && radarAlerts && !!alerts.data?.items.length && <View style={styles.section}>
      <SectionHeading title="Important alerts" action="Inbox" onPress={() => router.push('/notifications')} />
      {alerts.data.items.map(item => <Row key={item.id} icon={Bell} title={item.title} subtitle={item.body}
        onPress={() => router.push({ pathname: '/notifications/[id]', params: { id: item.id } })} />)}
    </View>}
    {personalization && radarAlerts && alerts.error && <View style={styles.section}>
      <DataError message={alerts.error} retry={alerts.retry} />
    </View>}
    <View style={styles.section}>
      <SectionHeading title="Radar highlights" action="Radar" onPress={() => router.push('/radar')} />
      <Rule />
      {!personalization ? <Copy tone="muted">Personalized highlights are off. You can still browse your watchlist and the public collection.</Copy> :
        feed.error ? <DataError message={feed.error} retry={feed.retry} /> :
          !feed.data ? <LoadingView /> : feed.data.items.length ? feed.data.items.map(article => <View key={article.id}>
            <ArticleRow article={article} />
            <Copy tone="muted" style={styles.relevance}>{article.relevance.explanation}</Copy>
          </View>) : <Copy tone="muted" style={styles.relevance}>Highlights appear when collected articles match your interests or followed topics.</Copy>}
    </View>
    {watchlist.error && <View style={styles.section}><DataError message={watchlist.error} retry={watchlist.retry} /></View>}
    {watchlist.data?.length === 0 && !feed.data?.items.length && <View style={styles.section}>
      <SectionHeading title="Follow a topic" />
      <Row icon={ListFilter} title="Start your watchlist" subtitle="Choose a topic to see what’s already available."
        onPress={() => router.push(radarRoute)} />
    </View>}
    {!watchlist.error && !!watchlist.data?.some(item => item.enabled && item.topic) && !coverage.data && !coverage.error &&
      <View style={styles.section}><LoadingView /></View>}
    {!!coverage.error && <View style={styles.section}><DataError message={coverage.error} retry={coverage.retry} /></View>}
    {!!coverage.data?.length && coverage.data.some(({ status }) => !status.ready || !feed.data?.items.length) && <View style={styles.section}>
      <SectionHeading title="Followed topics" action="Watchlist" onPress={() => router.push(radarRoute)} />
      {coverage.data.filter(({ status }) => !status.ready || !feed.data?.items.length).map(({ item, status }) =>
        <Row key={item.id} icon={Radio} title={item.topic!} subtitle={coverageLabel(status)} onPress={() =>
          router.push({ ...radarRoute, params: { ...radarRoute.params, watchlistId: item.id } })} />)}
    </View>}
    {insight ? <View style={styles.section}><InsightNote insight={insight} /></View> : activeGoal ? <View style={styles.section}>
      <SectionHeading title="An active goal" action="Goals" onPress={() => router.push('/goals')} />
      <Row icon={Target} title={activeGoal.title} onPress={() => router.push('/goals')} />
    </View> : null}
    {connected.length > 0 && <View style={styles.section}>
      <SectionHeading title="Connected apps" action="Plugins" onPress={() => router.push('/plugins')} />
      {connected.map(item => <Row key={item.slug} icon={Puzzle} title={item.name} subtitle="Mock connected"
        onPress={() => router.push({ pathname: '/integration/[id]', params: { id: item.slug } })} />)}
    </View>}
  </Screen>;
}

function coverageLabel(status: TopicStatus) {
  if (status.ready) return 'Articles available';
  if (status.state === 'review') return 'Sources awaiting review';
  if (status.state === 'ambiguous') return 'Topic confirmation needed';
  if (status.state === 'running') return 'Discovering sources';
  if (status.state === 'pending' || status.state === 'retry') return 'Source discovery queued';
  if (status.state === 'failed' || status.state === 'unavailable') return 'Source discovery unavailable';
  if (status.sources.length) return 'Waiting for articles';
  return status.state === 'complete' ? 'No eligible sources yet' : 'Private topic · Find public sources';
}

const styles = StyleSheet.create({
  topbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  intro: { marginTop: 25, marginBottom: 22, gap: 10 },
  greeting: { gap: 0, alignItems: 'flex-start' },
  badge: { position: 'absolute', right: -3, top: -3, minWidth: 17, borderRadius: 12, paddingHorizontal: 4, minHeight: 17, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 10, fontFamily: font.bold },
  briefing: { backgroundColor: '#1C2A20', overflow: 'hidden', borderColor: '#405442', borderWidth: 1, borderRadius: 23, minHeight: 205, justifyContent: 'space-between', padding: 20, gap: 30 },
  briefingArt: { position: 'absolute', right: -3, top: 9, bottom: 0, justifyContent: 'center', alignItems: 'center' },
  orbitGuide: { position: 'absolute', width: 186, height: 186, borderRadius: 125, borderWidth: StyleSheet.hairlineWidth, borderColor: '#536750', opacity: 0.65 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroLabel: { color: '#D4EEA1', fontFamily: font.bold, fontSize: 10, letterSpacing: 1.65 },
  heroContent: { alignSelf: 'flex-start', gap: 12, maxWidth: '76%' },
  heroTitle: { color: '#F2F0E8', fontFamily: font.display, fontSize: 38, lineHeight: 38, includeFontPadding: false },
  heroLink: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  heroLinkText: { color: '#D4EEA1', fontFamily: font.bold, fontSize: 12 },
  shortcuts: { flexDirection: 'row', gap: 9, marginTop: 12 },
  shortcut: { flex: 1, minHeight: 52, borderWidth: 1, borderRadius: 13, paddingHorizontal: 11, paddingVertical: 8, gap: 8, flexDirection: 'row', alignItems: 'center' },
  section: { marginTop: 24 },
  relevance: { marginTop: 6, fontSize: 12 },
});
