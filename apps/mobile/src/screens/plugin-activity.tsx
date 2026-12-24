import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { Clock3 } from '../icons';
import { pluginState, type PluginActivity } from '../plugin';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import {
  BackButton,
  Button,
  Copy,
  Label,
  LoadingView,
  Notice,
  PageHeading,
  Row,
  Screen,
  SectionHeading,
  Tag,
} from '../ui';
import { useAiResource } from './ai';
import { NewItem } from './lapse-editor';
import { DataError } from './discovery';

function readableDate(day: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(day + 'T12:00:00Z'));
}

export function PluginCard({
  entry,
  brief = false,
  prompt,
}: {
  prompt?: string;
  entry: PluginActivity;
  brief?: boolean;
}) {
  const router = useRouter();
  const { colors } = useJarvis();
  const { result } = entry;
  const review = (itemId: string) =>
    entry.mode === 'live' ? () => router.push({ pathname: '/lapse-editor', params: { itemId } }) : undefined;
  if (result?.categories)
    return (
      <View style={{ gap: 12 }}>
        <Label accent>New Lapse reminder</Label>
        <Copy>Choose an exact date and category to continue. Nothing has been created yet.</Copy>
        <NewItem prompt={prompt} categories={result.categories} />
      </View>
    );
  if (brief && entry.state === 'succeeded' && result)
    return (
      <View style={{ gap: 12 }}>
        <View style={styles.kicker}>
          <Clock3 size={20} color={colors.warning} />
          <Copy weight="bold" style={{ flex: 1 }}>
            {entry.mode === 'live' ? 'Upcoming in Lapse' : 'Upcoming expirations'}
          </Copy>
          <Copy tone="muted">Lapse</Copy>
        </View>
        <View style={{ paddingHorizontal: 12, backgroundColor: colors.raised, borderRadius: 14 }}>
          {result.items.map((item) => {
            const date = item.effectiveExpiryDate;
            const days =
              date && result.from ? Math.round((Date.parse(date) - Date.parse(result.from)) / 86400000) : null;
            const timing = item.event
              ? date
                ? [item.event.startTime || 'All day', item.event.timezone].join(' · ')
                : 'Occurs during this period'
              : days === 0
                ? 'Expires today'
                : days === 1
                  ? 'Expires tomorrow'
                  : days && days > 0
                    ? 'Expires in ' + days + ' days'
                    : item.category;
            return (
              <Row
                key={item.id}
                onPress={review(item.id)}
                title={item.name}
                subtitle={date ? timing + ' · ' + readableDate(date) : timing}
              />
            );
          })}
          {!result.items.length && <Row title="No upcoming expirations" />}
        </View>
        {entry.mode === 'mock' ? (
          <Copy tone="muted" style={{ fontSize: 12 }}>
            Simulated Lapse connection
          </Copy>
        ) : (
          <Copy tone="muted">Select an item to review its details.</Copy>
        )}
      </View>
    );
  return (
    <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={styles.kicker}>
        <Clock3 size={16} color={colors.accent} />
        <Label accent>{entry.mode === 'mock' ? 'MOCK LAPSE' : 'LAPSE'}</Label>
      </View>
      <SectionHeading title={entry.label} />
      {entry.state !== 'succeeded' && (
        <Copy tone="muted">
          {entry.code === 'PLUGIN_CONNECTION'
            ? 'Your authorization expired. Reconnect Lapse in Settings.'
            : entry.code === 'PLUGIN_CONFLICT'
              ? 'This record changed. Open it again before editing.'
              : entry.code === 'PLUGIN_ARGUMENTS'
                ? 'Check the Lapse category, permissions and dates.'
                : entry.state === 'ambiguous'
                  ? 'The change could not be verified. Check Lapse before trying again.'
                  : entry.code === 'PLUGIN_TIMEOUT' || entry.code === 'PLUGIN_RESPONSE'
                    ? 'Lapse didn’t respond as expected. Try again later.'
                    : pluginState[entry.state]}
        </Copy>
      )}
      {entry.mode === 'mock' && entry.state === 'succeeded' && entry.mutation && <Tag>Verified mock change</Tag>}
      {!result && entry.state === 'succeeded' && (
        <Copy tone="muted">The item details are no longer available to this connection.</Copy>
      )}
      {result?.from && result.to && (
        <Copy tone="muted">
          {readableDate(result.from)} – {readableDate(result.to)}
        </Copy>
      )}
      {entry.mode === 'live' && entry.mutation && entry.state === 'succeeded' && (
        <Copy weight="bold">{result?.deleted ? 'Deletion verified in Lapse' : 'Change verified in Lapse'}</Copy>
      )}
      {result &&
        !result.deleted &&
        (result.items.length ? (
          <>
            {result.items.map((item) => (
              <Row
                key={item.id}
                onPress={review(item.id)}
                title={item.name}
                subtitle={
                  item.event
                    ? [item.effectiveExpiryDate, item.event.startTime || 'All day', item.event.timezone]
                        .filter(Boolean)
                        .join(' · ')
                    : item.effectiveExpiryDate
                      ? `${readableDate(item.effectiveExpiryDate)} · ${item.renewalMode === 'AUTOMATIC' ? 'Renews automatically' : item.renewalMode === 'MANUAL' ? 'Manual renewal' : item.category}`
                      : `No expiration · ${item.category}`
                }
              />
            ))}
            {result.total > result.items.length && (
              <Copy tone="muted">
                Showing {result.items.length} of {result.total} items.
              </Copy>
            )}
          </>
        ) : (
          <Copy tone="muted">No items match this request.</Copy>
        ))}
      {entry.canConfirm && (
        <Button
          kind="outline"
          label="Review action"
          onPress={() => router.push({ pathname: '/plugin-action/[id]', params: { id: entry.id } })}
        />
      )}
    </View>
  );
}

const fieldNames: Record<string, string> = {
  expectedName: 'Current item',
  event: 'Schedule',
  reminderTimes: 'Reminder',
  itemName: 'Name',
  expiryType: 'Expiry type',
  expiryDate: 'Expiry date',
  mcId: 'Category',
  miId: 'Master item',
  renewalMode: 'Renewal mode',
  recurrenceYears: 'Repeat years',
  recurrenceMonths: 'Repeat months',
  recurrenceDays: 'Repeat days',
  expected_expiry_date: 'Expected expiry date',
  new_expiry_date: 'New expiry date',
  itemId: 'Item ID',
  version: 'Expected version',
};
const categories: Record<number, string> = { 1: 'Subscriptions', 2: 'Documents', 3: 'Home' };

function changeValue(field: string, value: NonNullable<PluginActivity['change']>[string], live: boolean) {
  if (Array.isArray(value)) return value.map((n) => (n === 0 ? 'At start' : String(n))).join(', ');
  if (typeof value === 'object')
    return [value.startDate, value.startTime || 'All day', value.timezone].join(' · ');
  if (live) return String(value);
  if (field === 'mcId' && typeof value === 'number') return categories[value] ?? String(value);
  if (field === 'miId' && value === 101) return 'Domain renewal';
  return String(value);
}

export function PluginAction() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { client, online } = useJarvis();
  const response = useAiResource(
    useCallback(() => client.request<PluginActivity>(`/plugin-actions/${id}`), [client, id]),
    true,
  );
  const action = useAction();
  const entry = response.data?.id === id ? response.data : undefined;
  const choose = (decision: 'confirm' | 'cancel') =>
    action.run(async () => {
      await client.request(`/plugin-actions/${id}/decision`, { method: 'POST', body: { decision } });
      response.retry();
    });
  return (
    <Screen full>
      <PageHeading
        title={entry?.canConfirm ? 'Review change' : 'Lapse'}
        back={<BackButton fallback="/plugins" />}
      />
      <View style={styles.stack}>
        {response.error ? (
          <DataError message={response.error} retry={response.retry} />
        ) : !entry ? (
          <LoadingView />
        ) : entry.canConfirm && entry.change ? (
          <>
            <Tag>{entry.mode === 'mock' ? 'Mock Lapse' : 'Lapse'}</Tag>
            <SectionHeading title={entry.label} />
            {Object.entries(entry.change)
              .filter(([key]) => !['itemId', 'version'].includes(key))
              .map(([key, value]) => (
                <Row
                  key={key}
                  title={fieldNames[key] ?? key}
                  subtitle={
                    key === 'mcId' && entry.mode === 'live'
                      ? entry.categoryName || 'Lapse category #' + String(value)
                      : changeValue(key, value, entry.mode === 'live')
                  }
                />
              ))}
            <Notice text="This confirmation is single-use and expires five minutes after the request." />
            <Button
              kind={entry.tool === 'lapse.items.delete' ? 'danger' : 'primary'}
              label={
                entry.mode === 'mock'
                  ? 'Confirm mock change'
                  : entry.tool === 'lapse.items.delete'
                    ? 'Delete permanently'
                    : 'Confirm in Lapse'
              }
              disabled={!online || action.busy}
              onPress={() => choose('confirm')}
            />
            <Button
              kind="quiet"
              label="Cancel action"
              disabled={!online || action.busy}
              onPress={() => choose('cancel')}
            />
          </>
        ) : (
          <PluginCard entry={entry} />
        )}
        {entry?.state === 'running' && <Button label="Check status" kind="outline" onPress={response.retry} />}
        {!!action.error && <Notice danger text={action.error} />}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  card: { padding: space.md, borderWidth: 1, borderRadius: 16, gap: space.sm },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
