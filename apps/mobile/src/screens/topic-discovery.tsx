import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Radio } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Label, LoadingView, Notice, Option, Row, SectionHeading, Tag } from '../ui';
import { useAiResource } from './ai';

export type PublicTopic = { id: string; name: string };
export type TopicStatus = {
  state: 'local' | 'linked' | 'consent_off' | 'pending' | 'running' | 'complete' | 'already_followed' | 'ambiguous' | 'review' | 'unavailable' | 'failed' | 'retry';
  topicName: string | null; coverage: 'unknown' | 'missing' | 'partial' | 'covered'; facets: string[];
  options: PublicTopic[]; sources: { name: string; origin: 'reuse' | 'discovery' | 'operator'; facets: string[] }[];
  ready: boolean; pendingReviews: number; schedulerEnabled: boolean;
};

function sameLabel(left: string, right: string) {
  const key = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  return key(left) === key(right);
}

export function TopicSuggestions({ input, select, includeExact = false }: { input: string; select: (name: string) => void; includeExact?: boolean }) {
  const { client } = useJarvis();
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input]);
  const result = useAiResource(useCallback(() => query.length >= 2
    ? client.request<PublicTopic[]>(`/topics?q=${encodeURIComponent(query)}`) : Promise.resolve([]), [client, query]));
  const alternatives = result.data?.filter(topic => includeExact || !sameLabel(topic.name, input));
  if (input.trim().length < 2 || !alternatives?.length) return null;
  return <View style={styles.stack}>
    <Label>PUBLIC TOPIC SUGGESTIONS</Label>
    {alternatives.slice(0, 3).map(item => <Row key={item.id} icon={Radio} title={item.name} onPress={() => select(item.name)} />)}
  </View>;
}

export function TopicDiscovery({ id, label, enabled, onArticles }: { id: string; label: string; enabled: boolean; onArticles: () => void }) {
  const { client, online, account, savePreferences } = useJarvis();
  const action = useAction();
  const collection = useAction();
  const [sharing, setSharing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [checks, setChecks] = useState(0);
  const result = useAiResource(useCallback(() => client.request<TopicStatus>(`/topics/watchlists/${id}`), [client, id]));
  const { data, retry } = result;
  const consent = account?.preferences.privacy.sourceDiscoveryConsent;
  const waiting = data?.state === 'pending' || data?.state === 'running' || data?.state === 'retry';
  const hasSources = !!data?.sources.length;
  const awaitingArticles = hasSources && !data?.ready;
  useEffect(() => { if (data?.ready) onArticles(); }, [data?.ready, onArticles]);
  const collect = () => collection.run(async () => {
    await client.request(`/topics/watchlists/${id}/collect`, { method: 'POST' });
    onArticles();
    retry();
  });
  useEffect(() => {
    if ((!waiting && !awaitingArticles) || !data?.schedulerEnabled || checks >= 12 || !online) return;
    const timer = setTimeout(() => { retry(); setChecks(count => count + 1); }, 2500);
    return () => clearTimeout(timer);
  }, [waiting, awaitingArticles, data?.schedulerEnabled, checks, online, retry]);

  function request(choice?: string) {
    action.run(async () => {
      if (!consent) await savePreferences({ privacy: { sourceDiscoveryConsent: true } });
      await client.request(`/topics/watchlists/${id}/discover`, { method: 'POST', body: { publicLabel: label, confirmedPublic: true, choice } });
      setSharing(false);
      setConfirmed(false);
      setChecks(0);
      retry();
    });
  }

  if (result.error) return <View style={styles.stack}>
    <Notice danger text={result.error} />
    <Button label="Retry topic coverage" kind="quiet" onPress={retry} />
  </View>;
  if (!data) return <LoadingView />;
  const state = data.state;
  const coverage = { unknown: 'Coverage to assess', missing: 'Coverage gap', partial: 'Partial coverage', covered: 'Covered' }[data.coverage];
  const canRequest = data.coverage !== 'covered' && ['local', 'linked', 'consent_off', 'failed', 'unavailable'].includes(state);
  const facets = data.facets.filter(facet => !sameLabel(facet, data.topicName ?? label));
  return <View style={styles.stack}>
    <SectionHeading title="Source coverage" />
    {data.topicName && !sameLabel(data.topicName, label) && <Copy weight="semibold">{data.topicName}</Copy>}
    {data.coverage !== 'unknown' && <Tag>{data.coverage === 'covered' && !data.ready ? 'Sources found' : coverage}</Tag>}
    {action.busy && <Notice text="Checking existing coverage and looking for relevant public sources." />}
    {collection.busy && <Notice text="Checking registered sources for recent articles." />}
    {state === 'complete' && !hasSources && <Notice text="No eligible sources were found for this topic yet." />}
    {!!facets.length && <Copy tone="muted">{facets.join(' · ')}</Copy>}
    {data.ready && <Notice text="Recent articles are available for this topic." />}
    {!!data.sources.length && <View>
      {data.sources.map(source => <Row key={source.name + source.origin} icon={Radio} title={source.name}
        subtitle={source.origin === 'reuse' ? 'Reused from the public registry' : 'Validated public source'} />)}
      {!data.ready && <>
        <Notice text="Waiting for recent articles from these sources." />
        <Button label="Check for articles" kind="quiet" disabled={collection.busy || !online || !enabled} onPress={collect} />
      </>}
    </View>}
    {waiting && state !== 'retry' && <Notice text={state === 'running' ? 'Discovering and validating public sources.' :
      data.schedulerEnabled ? 'Source discovery is queued.' : 'Source discovery is queued for an operator run.'} />}
    {state === 'review' && <Notice text={`${data.pendingReviews} validated ${data.pendingReviews === 1 ? 'source needs' : 'sources need'} operator review.`} />}
    {state === 'unavailable' && <Notice text="Web search is unavailable. Existing public sources and articles stay accessible." />}
    {state === 'retry' && <Notice text="Discovery is waiting for a later run." />}
    {state === 'failed' && <Notice danger text="Discovery could not finish. You can still browse collected articles." />}
    {state === 'already_followed' && <Notice text="This public topic is already followed. Your original label stays in the watchlist." />}
    {state === 'ambiguous' && <View style={styles.stack}>
      <Notice text="Choose an existing public topic only if it means the same thing." />
      {data.options.map(item => <Button key={item.id} label={`Use ${item.name}`} kind="outline"
        disabled={action.busy || !online || !enabled || !consent} onPress={() => request(item.id)} />)}
      <Copy tone="muted">Leave this watchlist private if those choices are different.</Copy>
    </View>}
    {canRequest && !sharing && <Button label="Find public sources" kind="outline" disabled={!enabled || !online}
      onPress={() => setSharing(true)} />}
    {sharing && <View style={styles.stack}>
      <Notice text={`Only the public label “${label}” may be sent to the configured AI and search providers. Confirm that it is safe to share.`} />
      {!consent && <Copy tone="muted">Requesting discovery enables public source discovery in Privacy. Each new topic still needs your confirmation.</Copy>}
      <Option label="This is a public topic" selected={confirmed} onPress={() => setConfirmed(value => !value)} />
      <Button label="Request source discovery" disabled={!confirmed || !online || action.busy} onPress={() => request()} />
      <Button label="Keep private" kind="quiet" onPress={() => setSharing(false)} />
    </View>}
    {(action.error || collection.error) && <Notice danger text={action.error || collection.error!} />}
    {(waiting || awaitingArticles || state === 'retry' || state === 'review') && <Button label="Check discovery status" kind="quiet" onPress={retry} />}
  </View>;
}

const styles = StyleSheet.create({ stack: { gap: space.sm } });
