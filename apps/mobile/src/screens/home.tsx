import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { ArrowRight, AudioLines, Bell, BookOpen, CalendarClock, Clock3, Orbit, Radar, Target } from '../icons';
import { useJarvis } from '../state';
import { Button, Copy, Display, IconButton, Label, Row, Rule, Screen } from '../ui';
import { Brand } from './entry';
import { useLatestBriefing, useUnread } from './proactive';
import { usePluginCatalog } from './plugins';
import { useAiResource } from './ai';
import type { Page } from './discovery';
import type { FeedArticle } from './radar-personal';
import { useMonitors, localWhen } from './automations';

export function Home() {
  const { colors, client, prefs, account } = useJarvis();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(timer);
  }, []);
  const zone = prefs.profile.timezone;
  const hour = Number(now.toLocaleString('en', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }));
  const name = prefs.profile.name.trim().split(/\s+/)[0];
  const personalized = !!account?.preferences.privacy.personalization;
  const tasks = useMonitors();
  const unread = useUnread();
  const latest = useLatestBriefing();
  const catalog = usePluginCatalog();
  const feed = useAiResource(
    useCallback(
      () =>
        personalized
          ? client.request<Page<FeedArticle>>('/radar/feed?limit=1')
          : Promise.resolve({ items: [], hasMore: false }),
      [client, personalized],
    ),
  );
  const briefing = latest.data?.briefing;
  const lapse = catalog.data?.find((p) => p.slug === 'lapse');
  const soon =
    personalized && lapse?.connected && !latest.error && !catalog.error
      ? (briefing?.pluginActivity?.result?.items ?? [])
      : [];
  const checked = personalized && !tasks.error && tasks.data?.canRead ? tasks.data.upcoming : undefined;
  const goal = personalized
    ? account?.goals
        .filter((g) => g.status === 'active')
        .sort(
          (a, b) => (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999') || b.priority - a.priority,
        )[0]
    : null;
  const next = personalized && tasks.data?.items.find((m) => m.enabled);
  const top = personalized && feed.data?.items[0];
  const unreadCount = unread.data?.count;
  const state = latest.data?.state;
  const failures = [
    { label: 'daily briefing', error: latest.error, retry: latest.refresh },
    { label: 'connected apps', error: catalog.error, retry: catalog.retry },
    { label: 'automations', error: tasks.error, retry: tasks.retry },
    { label: 'Radar', error: feed.error, retry: feed.retry },
    { label: 'notifications', error: unread.error, retry: unread.retry },
  ].filter((section) => section.error);
  const headline = latest.error
    ? 'Briefing unavailable'
    : state === 'ready'
      ? soon.length
        ? 'Your day ahead'
        : briefing?.articles.length || briefing?.insight || briefing?.monitors?.length
          ? 'Ready to read'
          : 'A quiet day'
      : state === 'disabled'
        ? 'Set up your briefing'
        : state === 'failed'
          ? 'Review your briefing'
          : !state || state === 'waiting'
            ? 'Today’s briefing'
            : 'Preparing your briefing';
  const subtitle = latest.error
    ? null
    : !state
      ? 'Checking for updates…'
      : state === 'waiting'
        ? latest.data?.schedulerEnabled && latest.data.nextAt
          ? 'Scheduled · ' + localWhen(latest.data.nextAt, zone)
          : 'Generate a summary on demand'
        : state === 'ready' && briefing?.generatedAt
          ? localWhen(briefing.generatedAt, zone)
          : null;

  function refresh() {
    latest.refresh();
    catalog.retry();
    tasks.retry();
    feed.retry();
    unread.retry();
  }
  return (
    <Screen onRefresh={refresh}>
      <View style={styles.bar}>
        <View style={{ flex: 1 }}>
          <Brand />
        </View>
        <IconButton
          plain
          icon={Bell}
          label={unreadCount ? 'Notifications, ' + unreadCount + ' unread' : 'Notifications'}
          onPress={() => router.push('/notifications')}
        />
        {!!unreadCount && <View style={[styles.dot, { backgroundColor: colors.accent }]} />}
      </View>
      <View style={styles.intro}>
        <Label>
          {now.toLocaleDateString('en', { timeZone: zone, weekday: 'long', month: 'short', day: 'numeric' })} ·{' '}
          {now.toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })}
        </Label>
        <Display size={width < 360 || fontScale > 1.2 ? 34 : 40}>
          {hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}
          {name ? ', ' + name : ''}.
        </Display>
      </View>
      <View style={[styles.assistant, { backgroundColor: colors.accentWash }]}>
        <Pressable accessibilityRole="button" onPress={() => router.push('/assistant')} style={styles.ask}>
          <Orbit size={24} color={colors.accent} />
          <Copy weight="semibold" tone="accent" style={{ fontSize: 16, flex: 1 }}>
            Ask JARVIS
          </Copy>
        </Pressable>
        <IconButton icon={AudioLines} plain label="Open Voice Mode" onPress={() => router.push('/voice')} />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open daily briefing"
        onPress={() => router.push('/briefing')}
        style={({ pressed }) => [styles.brief, { backgroundColor: pressed ? colors.raised : colors.surface }]}
      >
        <View style={styles.bar}>
          <BookOpen size={17} color={colors.accent} />
          <View style={{ flex: 1 }}>
            <Label accent>Daily briefing</Label>
          </View>
          <ArrowRight color={colors.accent} size={18} />
        </View>
        <Copy weight="bold" style={{ fontSize: 21, lineHeight: 29 }}>
          {headline}
        </Copy>
        {!!subtitle && <Copy tone="muted">{subtitle}</Copy>}
        {soon.slice(0, 2).map((item) => (
          <View key={item.id} style={{ gap: 6 }}>
            <Rule />
            <Copy weight="semibold">{item.name}</Copy>
            <Copy tone="muted">
              {[
                item.event ? 'Event' : 'Expires',
                item.effectiveExpiryDate
                  ? new Date(item.effectiveExpiryDate + 'T12:00:00Z').toLocaleDateString('en', {
                      day: 'numeric',
                      month: 'short',
                      weekday: 'short',
                      timeZone: 'UTC',
                    })
                  : 'This week',
                item.event?.startTime,
                item.event?.timezone,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Copy>
          </View>
        ))}
      </Pressable>
      <View style={styles.section}>
        <Label>On your horizon</Label>
        {checked?.items
          .filter((item) => !soon.some((s) => s.id === item.id))
          .map((item) => (
            <Row
              key={item.id}
              icon={Clock3}
              title={item.name}
              subtitle={[
                item.event ? 'Event' : 'Expires',
                item.effectiveExpiryDate,
                item.event?.startTime,
                item.event?.timezone,
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => router.push({ pathname: '/lapse-editor', params: { itemId: item.id } })}
            />
          ))}
        {goal && (
          <Row
            icon={Target}
            title={goal.title}
            subtitle={goal.targetDate ? 'Goal · ' + goal.targetDate : 'Active goal'}
            onPress={() => router.push('/goals')}
          />
        )}
        {!!unreadCount && (
          <Row
            icon={Bell}
            title={unreadCount === 1 ? 'One unread update' : unreadCount + ' unread updates'}
            onPress={() => router.push('/notifications')}
          />
        )}
        {next && (
          <Row
            icon={CalendarClock}
            title={next.topic || 'Lapse reminders'}
            subtitle={'Next check · ' + localWhen(next.nextAt, zone)}
            onPress={() => router.push('/automations')}
          />
        )}
        {latest.data?.insight && personalized && !goal && (
          <Row
            icon={Target}
            title={latest.data.insight.title}
            subtitle={latest.data.insight.body}
            onPress={() => router.push('/notifications')}
          />
        )}
        {lapse && (
          <Row
            icon={Clock3}
            title={
              lapse.connected
                ? 'Lapse'
                : lapse.reconnect
                  ? 'Reconnect Lapse'
                  : lapse.liveAvailable
                    ? 'Connect Lapse'
                    : 'Lapse'
            }
            subtitle={
              lapse.connected
                ? 'Review reminders and expirations'
                : lapse.liveAvailable
                  ? 'Bring reminders into your day'
                  : 'The workspace owner needs to enable linking'
            }
            onPress={() => router.push('/integration/lapse')}
          />
        )}
        {personalized &&
          tasks.data &&
          tasks.data.available !== false &&
          !tasks.error &&
          !goal &&
          !next &&
          !unreadCount && (
            <Row
              icon={CalendarClock}
              title="Set up a recurring check"
              subtitle="Monitor a topic you follow"
              onPress={() => router.push('/automations')}
            />
          )}
      </View>
      {top && (
        <View style={styles.section}>
          <Rule />
          <Label>From your Radar</Label>
          <Row
            icon={Radar}
            title={top.title}
            subtitle={top.relevance?.explanation || top.source?.name}
            onPress={() => router.push({ pathname: '/article/[id]', params: { id: top.id } })}
          />
        </View>
      )}
      {failures.length > 0 && (
        <View style={styles.section}>
          <Copy tone="muted" accessibilityLiveRegion="polite">
            Couldn’t load {failures.map((section) => section.label).join(', ')}.
          </Copy>
          <Button
            kind="outline"
            label={failures.length === 1 ? 'Retry ' + failures[0].label : 'Retry missed updates'}
            onPress={() => failures.forEach((section) => section.retry())}
          />
        </View>
      )}
    </Screen>
  );
}
const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  intro: { gap: 6, marginTop: 18, marginBottom: 20 },
  dot: { position: 'absolute', right: 9, top: 8, width: 8, height: 8, borderRadius: 4 },
  assistant: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderRadius: 28,
    marginBottom: 18,
  },
  ask: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 8, minHeight: 56 },
  brief: { padding: 19, borderRadius: 20, gap: 9 },
  section: { marginTop: 22, gap: 7 },
});
