import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { Clock3 } from '../icons';
import { pluginState, type PluginActivity, type PluginItem } from '../plugin';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Label, LoadingView, Notice, PageHeading, Row, Screen, SectionHeading, Tag } from '../ui';
import { useAiResource } from './ai';
import { DataError } from './discovery';

function readableDate(day: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(day + 'T12:00:00Z'));
}

function itemDetail(item: PluginItem) {
  if (!item.event) return [item.effectiveExpiryDate ? readableDate(item.effectiveExpiryDate) : 'No expiration', item.category].join(' · ');
  const { date, startsAt, allDay, timezone, status } = item.event;
  let when = date ? readableDate(date) : status === 'ENDED' ? 'Ended' : 'Schedule in Lapse';
  if (!allDay && startsAt) {
    try { when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(startsAt)); }
    catch { /* Retain the date when the platform does not support this timezone. */ }
  }
  return [when, allDay ? 'All day' : 'Event', item.category].join(' · ');
}

export function PluginCard({ entry, brief = false }: { entry: PluginActivity; brief?: boolean }) {
  const router = useRouter();
  const { colors } = useJarvis();
  const { result } = entry;
  return <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
    <View style={styles.kicker}><Clock3 size={16} color={colors.accent} /><Label accent>{entry.mode === 'mock' ? 'MOCK LAPSE' : 'LAPSE · READ-ONLY'}</Label></View>
    <SectionHeading title={brief ? entry.mode === 'live' ? 'Upcoming in Lapse' : 'Upcoming expirations' : entry.label} />
    {entry.state !== 'succeeded' && <Copy tone="muted">{entry.code === 'PLUGIN_RELINK' ? 'Reauthorize Lapse in Plugins to continue.' :
      entry.code === 'PLUGIN_BUSY' ? 'The Lapse connection is refreshing. Try again shortly.' : pluginState[entry.state]}</Copy>}
    {entry.state === 'succeeded' && entry.mutation && <Tag>Verified mock change</Tag>}
    {!result && entry.state === 'succeeded' && <Copy tone="muted">The item details are no longer available to this connection.</Copy>}
    {result?.from && result.to && <Copy tone="muted">{readableDate(result.from)} – {readableDate(result.to)}</Copy>}
    {result && (result.items.length ? <>
      {result.items.map(item => <Row key={item.id} title={item.name}
        subtitle={itemDetail(item)} />)}
      {result.hasMore ? <Copy tone="muted">More results may be available. Try a shorter date range.</Copy> :
        result.total > result.items.length && <Copy tone="muted">Showing {result.items.length} of {result.total} items.</Copy>}
    </> : <Copy tone="muted">{result.hasMore ? 'The search reached its limit. Try a shorter date range.' : 'No items match this request.'}</Copy>)}
    {entry.canConfirm && <Button kind="outline" label="Review action" onPress={() => router.push({ pathname: '/plugin-action/[id]', params: { id: entry.id } })} />}
    {entry.state === 'ambiguous' && <Notice text="Check the item before submitting another change." />}
  </View>;
}

const fieldNames: Record<string, string> = {
  itemName: 'Name', expiryType: 'Expiry type', expiryDate: 'Expiry date', mcId: 'Category', miId: 'Master item',
  renewalMode: 'Renewal mode', recurrenceYears: 'Repeat years', recurrenceMonths: 'Repeat months', recurrenceDays: 'Repeat days',
  expected_expiry_date: 'Expected expiry date', new_expiry_date: 'New expiry date', itemId: 'Item ID', version: 'Expected version',
};
const categories: Record<number, string> = { 1: 'Subscriptions', 2: 'Documents', 3: 'Home' };

function changeValue(field: string, value: string | number) {
  if (field === 'mcId' && typeof value === 'number') return categories[value] ?? String(value);
  if (field === 'miId' && value === 101) return 'Domain renewal';
  return String(value);
}

export function PluginAction() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { client, online } = useJarvis();
  const response = useAiResource(useCallback(() => client.request<PluginActivity>(`/plugin-actions/${id}`), [client, id]));
  const action = useAction();
  const entry = response.data?.id === id ? response.data : undefined;
  const choose = (decision: 'confirm' | 'cancel') => action.run(async () => {
    await client.request(`/plugin-actions/${id}/decision`, { method: 'POST', body: { decision } });
    response.retry();
  });
  return <Screen full>
    <PageHeading title={entry?.label ?? 'Plugin action'} description="Review this action before making a change." back={<BackButton fallback="/plugins" />} />
    <View style={styles.stack}>
      {response.error ? <DataError message={response.error} retry={response.retry} /> : !entry ? <LoadingView /> :
        entry.canConfirm && entry.change ? <>
          <Tag>Mock Lapse</Tag>
          <SectionHeading title="Proposed change" />
          {Object.entries(entry.change).map(([key, value]) => <Row key={key} title={fieldNames[key] ?? key} subtitle={changeValue(key, value)} />)}
          <Notice text="This confirmation is single-use and expires five minutes after the request." />
          <Button label="Confirm mock change" disabled={!online || action.busy} onPress={() => choose('confirm')} />
          <Button kind="quiet" label="Cancel action" disabled={!online || action.busy} onPress={() => choose('cancel')} />
        </> : <PluginCard entry={entry} />}
      {entry?.state === 'running' && <Button label="Check status" kind="outline" onPress={response.retry} />}
      {!!action.error && <Notice danger text={action.error} />}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  card: { padding: space.md, borderWidth: 1, borderRadius: 16, gap: space.sm },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
