import type { PluginActivity } from '../plugin';
import { PluginCard } from './plugin-activity';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Bell, BookOpen, CalendarClock, CircleDot, Radio, Sparkles } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Display, ExternalButton, Label, LoadingView, Notice, PageHeading, Row, Screen, SectionHeading, StateView, Tag } from '../ui';
import { useAiResource } from './ai';
import { DataError, type Article, type Page } from './discovery';
import { listenForPushChanges, listenForPushTap } from '../push-platform';

type Target = { kind: 'goals' } | { kind: 'article' | 'briefing'; id: string };
type Insight = { title: string; body: string; action: string; target: Target };
type BriefingStatus = 'queued' | 'generating' | 'ready' | 'failed';
type BriefingItem = { id: string; kind: 'daily' | 'manual'; localDate: string; timezone: string;
  status: BriefingStatus; method: 'mock' | 'ai' | 'local' | null; generatedAt: string | null };
type BriefingData = BriefingItem & { articles: Article[]; insight: Insight | null; pluginActivity?: PluginActivity | null };
type Latest = {
  state: BriefingStatus | 'disabled' | 'waiting'; briefing: BriefingData | null; insight?: Insight | null; nextAt: string | null;
  schedulerEnabled: boolean; previous?: BriefingItem | null;
};
export type Notification = { id: string; title: string; body: string; kind: 'briefing' | 'radar' | 'insight'; readAt: string | null;
  createdAt: string; target: Target | null; related: { id: string; title: string }[] };
const notificationIcon = { briefing: BookOpen, radar: Radio, insight: Sparkles };
const progress = (status?: string) => status === 'queued' || status === 'generating';
const briefStatus = { queued: 'Queued', generating: 'Generating', ready: 'Ready', failed: 'Unavailable' };

function useTarget() {
  const router = useRouter();
  return useCallback((target: Target, replace = false) => {
    const route = target.kind === 'goals' ? '/goals' as const :
      target.kind === 'article' ? { pathname: '/article/[id]' as const, params: { id: target.id } } :
        { pathname: '/briefing-detail/[id]' as const, params: { id: target.id } };
    if (replace) router.replace(route);
    else router.push(route);
  }, [router]);
}

export function PushBridge() {
  const { client, account } = useJarvis();
  const router = useRouter();
  const owner = account?.profile.onboardedAt ? account.user.id : undefined;
  const push = !!account?.preferences.notifications.push;
  useEffect(() => {
    if (!owner) return;
    return listenForPushChanges({ client, owner, enabled: push });
  }, [client, owner, push]);
  useEffect(() => {
    if (!owner) return;
    return listenForPushTap(id => router.push({ pathname: '/notifications/[id]', params: { id, source: 'push' } }));
  }, [owner, router]);
  return null;
}

export function useLatestBriefing() {
  const { client, online } = useJarvis();
  const [checks, setChecks] = useState(0);
  const result = useAiResource(useCallback(() => client.request<Latest>('/briefings/latest'), [client]));
  const { retry } = result;
  const waiting = progress(result.data?.state);
  const scheduled = result.data?.schedulerEnabled;
  useEffect(() => {
    if (!waiting || !scheduled || checks >= 12 || !online) return;
    const timer = setTimeout(() => { setChecks(value => value + 1); retry(); }, 2000);
    return () => clearTimeout(timer);
  }, [waiting, scheduled, checks, online, retry]);
  return { ...result, refresh: () => { setChecks(0); retry(); } };
}

export function useUnread() {
  const { client } = useJarvis();
  return useAiResource(useCallback(() => client.request<{ count: number }>('/notifications/unread'), [client]));
}

function dateLabel(day: string) {
  return new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
}

export function InsightNote({ insight }: { insight: Insight }) {
  const { colors } = useJarvis();
  const go = useTarget();
  return <View style={[styles.insight, { borderLeftColor: colors.accent }]}>
    <Label accent>PERSONAL INSIGHT</Label>
    <Display size={30}>{insight.title}</Display>
    <Copy tone="muted">{insight.body}</Copy>
    <Button label={insight.action} kind="quiet" onPress={() => go(insight.target)} />
  </View>;
}

function BriefingBody({ data }: { data: BriefingData }) {
  const go = useTarget();
  const hasUpdates = data.articles.length > 0 || !!data.insight || !!data.pluginActivity;
  if (data.status !== 'ready') {
    return <StateView icon={CalendarClock} title={briefStatus[data.status]}
      description={data.status === 'failed' ? 'JARVIS couldn’t finish this briefing.' : 'This briefing is waiting for a worker run.'} />;
  }
  return <View style={styles.stack}>
    <View style={styles.meta}>{data.method === 'mock' && <Tag>Simulated AI</Tag>}
      {data.method === 'ai' && <Tag>AI-selected excerpts</Tag>}
      {data.method === 'local' && <Tag>On-server selection</Tag>}
    </View>
    {hasUpdates ? <>
      {data.articles.length > 0 && <View style={styles.stack}>
        <SectionHeading title="From Radar" />
        {data.articles.map(article => <View key={article.id}><Row icon={Radio} title={article.title}
          subtitle={[article.source?.name, article.excerpt].filter(Boolean).join('\n')} onPress={() => go({ kind: 'article', id: article.id })} />
          {article.url && <ExternalButton label={`Read at ${article.source?.name ?? 'original source'}`} url={article.url} />}
        </View>)}
      </View>}
      {data.insight && <InsightNote insight={data.insight} />}
      {data.pluginActivity && <PluginCard entry={data.pluginActivity} brief />}
    </> : <StateView icon={CircleDot} title="A quiet briefing." description="There are no qualifying updates in this briefing." />}
  </View>;
}

export function Briefing() {
  const router = useRouter();
  const { client, online, prefs } = useJarvis();
  const result = useLatestBriefing();
  const action = useAction();
  const data = result.data;
  const time = data?.nextAt ? new Intl.DateTimeFormat(undefined, {
    hour: 'numeric', minute: '2-digit', timeZone: prefs.profile.timezone,
  }).format(new Date(data.nextAt)) : '';
  return <Screen full>
    <PageHeading title="Daily briefing" description={data?.briefing ? dateLabel(data.briefing.localDate) : undefined}
      back={<BackButton />} action={<Button label="History" kind="quiet" onPress={() => router.push('/briefing-history')} />} />
    <View style={styles.stack}>
      {!online && <Notice text="You’re offline. Connect to check for updates." />}
      {result.error && <DataError message={result.error} retry={result.refresh} />}
      {!data && !result.error && <LoadingView />}
      {data?.state === 'disabled' && <StateView icon={CalendarClock} title="Briefings are off." description="Enable your daily briefing in notification settings."
        action="Notification settings" onPress={() => router.push('/preference/notifications')} />}
      {data?.state === 'waiting' && <StateView icon={BookOpen} title="Today’s briefing isn’t ready."
        description={data.schedulerEnabled ? `Today’s briefing is scheduled around ${time} local time.` : 'Briefings are processed by an operator run in this environment.'} />}
      {data?.briefing && <BriefingBody data={data.briefing} />}
      {data && data.state !== 'disabled' && <Button kind="outline" label={progress(data.state) ? 'Check briefing status' :
        data.state === 'ready' ? 'Request a refresh' : 'Request briefing'}
        disabled={!online || action.busy} onPress={() => {
          if (progress(data.state)) result.refresh();
          else action.run(async () => { await client.request('/briefings/refresh', { method: 'POST' }); result.refresh(); });
        }} />}
      {!!action.error && <Notice danger text={action.error} />}
    </View>
  </Screen>;
}

export function BriefingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { client } = useJarvis();
  const result = useAiResource(useCallback(() => client.request<BriefingData>(`/briefings/${id}`), [client, id]));
  return <Screen full>
    <PageHeading title="Briefing" description={result.data ? dateLabel(result.data.localDate) : undefined} back={<BackButton fallback="/briefing" />} />
    {result.error ? <DataError message={result.error} retry={result.retry} /> : result.data ? <BriefingBody data={result.data} /> : <LoadingView />}
  </Screen>;
}

export function BriefingHistory() {
  const router = useRouter();
  const { client } = useJarvis();
  const [offset, setOffset] = useState(0);
  const result = useAiResource(useCallback(() => client.request<Page<BriefingItem>>(`/briefings?offset=${offset}`), [client, offset]));
  return <Screen full>
    <PageHeading title="Briefing history" back={<BackButton fallback="/briefing" />} />
    {result.error ? <DataError message={result.error} retry={result.retry} /> : !result.data ? <LoadingView /> :
      result.data.items.length === 0 ? <StateView icon={BookOpen} title="No briefings yet." description="Your generated briefings will appear here." /> :
        <View style={styles.stack}>
          {result.data.items.map(item => <Row key={item.id} icon={BookOpen} title={dateLabel(item.localDate)}
            subtitle={(item.kind === 'manual' ? 'Refresh' : 'Daily briefing') + ' · ' + briefStatus[item.status]}
            onPress={() => router.push({ pathname: '/briefing-detail/[id]', params: { id: item.id } })} />)}
          <Pages offset={offset} update={setOffset} more={result.data.hasMore} />
        </View>}
  </Screen>;
}

export function NotificationCenter() {
  const router = useRouter();
  const { client, prefs, online } = useJarvis();
  const [offset, setOffset] = useState(0);
  const result = useAiResource(useCallback(() => client.request<Page<Notification>>(`/notifications?offset=${offset}`), [client, offset]));
  const unread = useUnread();
  const action = useAction();
  const short = (value: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric',
    minute: '2-digit', timeZone: prefs.profile.timezone }).format(new Date(value));
  return <Screen full>
    <PageHeading title="Notifications" description="Your briefings, alerts, and personal insights." back={<BackButton />} />
    <View style={styles.stack}>
      <SectionHeading title={unread.data?.count ? `${unread.data.count} unread` : 'Updates'} />
      {!!unread.data?.count && <Button label="Mark all as read" disabled={action.busy || !online} kind="outline" onPress={() => action.run(async () => {
        await client.request('/notifications/read-all', { method: 'PATCH' });
        result.retry();
        unread.retry();
      })} />}
      {!online && <Notice text="You’re offline. Connect to refresh notifications." />}
      {!!action.error && <Notice danger text={action.error} />}
      {result.error ? <DataError message={result.error} retry={result.retry} /> : !result.data ? <LoadingView /> :
        result.data.items.length === 0 ? <StateView icon={Bell} title="You’re all caught up." description="New updates will appear when they’re ready."
          action="Notification settings" onPress={() => router.push('/preference/notifications')} /> : <>
          {result.data.items.map(row => <Row key={row.id} icon={notificationIcon[row.kind]} title={row.title}
            subtitle={row.body + '\n' + short(row.createdAt)} trailing={row.readAt ? undefined : <Tag>Unread</Tag>}
            onPress={() => router.push({ pathname: '/notifications/[id]', params: { id: row.id } })} />)}
          <Pages offset={offset} update={setOffset} more={result.data.hasMore} />
        </>}
    </View>
  </Screen>;
}

export function NotificationDetail() {
  const { id, source } = useLocalSearchParams<{ id: string; source?: string }>();
  const opened = useRef<string | undefined>(undefined);
  const { client, account } = useJarvis();
  const go = useTarget();
  const result = useAiResource(useCallback(async () => {
    const owner = account!.user.id;
    const notification = await client.requestForUser<Notification>(owner, `/notifications/${id}`);
    await client.requestForUser(owner, `/notifications/${id}/read`, { method: 'PATCH' });
    return notification;
  }, [client, account?.user.id, id]));
  const data = result.data;
  useEffect(() => {
    if (source === 'push' && data?.id === id && data.target && opened.current !== id) {
      opened.current = id;
      go(data.target, true);
    }
  }, [data, id, source, go]);
  return <Screen full>
    <PageHeading title={data?.title ?? 'Notification'} back={<BackButton fallback="/notifications" />} />
    {result.error ? <DataError message={result.error} retry={result.retry} /> : !data ? <LoadingView /> :
      <View style={styles.stack}>
        <Copy tone="muted">{data.body}</Copy>
        {data.target ? <Button label={data.target.kind === 'briefing' ? 'Open briefing' : data.target.kind === 'article' ? 'Read article' : 'View goals'}
          onPress={() => go(data.target!)} /> : <Notice text="The original update is no longer available." />}
        {!!data.related.length && <View style={styles.stack}>
          <SectionHeading title="On the same topic" />
          {data.related.map(article => <Row key={article.id} icon={Radio} title={article.title}
            onPress={() => go({ kind: 'article', id: article.id })} />)}
        </View>}
      </View>}
  </Screen>;
}

function Pages({ offset, update, more }: { offset: number; update: (value: number) => void; more: boolean }) {
  return offset || more ? <View style={styles.meta}>
    {!!offset && <Button label="Previous" kind="quiet" onPress={() => update(Math.max(0, offset - 20))} />}
    {more && <Button label="Next" kind="outline" onPress={() => update(offset + 20)} />}
  </View> : null;
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  insight: { borderLeftWidth: 2, paddingLeft: space.md, paddingVertical: space.xs, gap: space.sm, alignItems: 'flex-start' },
});
