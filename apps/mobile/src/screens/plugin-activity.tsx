import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { Clock3 } from '../icons';
import { pluginState, type PluginActivity } from '../plugin';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Label, LoadingView, Notice, PageHeading, Row, Screen, SectionHeading, Tag } from '../ui';
import { useAiResource } from './ai';
import { DataError } from './discovery';

function readableDate(day: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(day + 'T12:00:00Z'));
}

export function PluginCard({ entry, brief = false }: { entry: PluginActivity; brief?: boolean }) {
  const router = useRouter();
  const { colors } = useJarvis();
  const { result } = entry;
  if (brief && entry.state === 'succeeded' && result) return <View style={{ gap: 12 }}>
    <View style={styles.kicker}>
      <Clock3 size={20} color={colors.warning} />
      <Copy weight="bold" style={{ flex: 1 }}>Upcoming expirations</Copy>
      <Copy tone="muted">Lapse</Copy>
    </View>
    <View style={{ paddingHorizontal: 12, backgroundColor: colors.raised, borderRadius: 14 }}>
      {result.items.map(item => {
        const date = item.effectiveExpiryDate;
        const days = date && result.from ? Math.round((Date.parse(date) - Date.parse(result.from)) / 86400000) : null;
        const timing = days === 0 ? 'Expires today' : days === 1 ? 'Expires tomorrow' :
          days && days > 0 ? 'Expires in ' + days + ' days' : item.category;
        return <Row key={item.id} title={item.name} subtitle={date ? timing + ' · ' + readableDate(date) : timing} />;
      })}
      {!result.items.length && <Row title="No upcoming expirations" />}
    </View>
    {entry.mode === 'mock' ? <Copy tone="muted" style={{ fontSize: 12 }}>Simulated Lapse connection</Copy>
      : <Copy tone="muted">Manage these items and reminders in Lapse.</Copy>}
  </View>;
  return <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
    <View style={styles.kicker}><Clock3 size={16} color={colors.accent} /><Label accent>{entry.mode === 'mock' ? 'MOCK LAPSE' : 'LAPSE'}</Label></View>
    <SectionHeading title={entry.label} />
    {entry.state !== 'succeeded' && <Copy tone="muted">{
      entry.code==='PLUGIN_CONNECTION'?'Your authorization expired. Reconnect Lapse in Settings.':
      entry.code==='PLUGIN_ARGUMENTS'?'No unique category found. Try asking for all Lapse expirations.':
      entry.code==='PLUGIN_TIMEOUT'||entry.code==='PLUGIN_RESPONSE'?'Lapse didn’t respond as expected. Try again later.':
      pluginState[entry.state]
    }</Copy>}
    {entry.mode==='mock'&& entry.state === 'succeeded' && entry.mutation && <Tag>Verified mock change</Tag>}
    {!result && entry.state === 'succeeded' && <Copy tone="muted">The item details are no longer available to this connection.</Copy>}
    {result?.from && result.to && <Copy tone="muted">{readableDate(result.from)} – {readableDate(result.to)}</Copy>}
    {result && (result.items.length ? <>
      {result.items.map(item => <Row key={item.id} title={item.name}
        subtitle={item.effectiveExpiryDate ? `${readableDate(item.effectiveExpiryDate)} · ${item.renewalMode==='AUTOMATIC'?'Renews automatically':item.renewalMode==='MANUAL'?'Manual renewal':item.category}` : `No expiration · ${item.category}`} />)}
      {result.total > result.items.length && <Copy tone="muted">Showing {result.items.length} of {result.total} items.</Copy>}
    </> : <Copy tone="muted">No items match this request.</Copy>)}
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
    <PageHeading title={entry?.canConfirm?'Review change':'Lapse'} back={<BackButton fallback="/plugins" />} />
    <View style={styles.stack}>
      {response.error ? <DataError message={response.error} retry={response.retry} /> : !entry ? <LoadingView /> :
        entry.canConfirm && entry.change ? <>
          <Tag>{entry.mode === 'mock' ? 'Mock Lapse' : 'Lapse'}</Tag>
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
