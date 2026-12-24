import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import type { PluginActivity, PluginDetails, PluginItem } from '../plugin';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Field, Label, LoadingView, Notice, Option, PageHeading, Screen } from '../ui';
import { useAiResource } from './ai';
import { DataError } from './discovery';
import { Toggle, validTime } from './profile-fields';

function dateValid(date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  );
}

// A draft stays in memory. Only the opaque review ID is passed through navigation.
function useStage() {
  const router = useRouter();
  const { client } = useJarvis();
  const action = useAction();
  const [key, setKey] = useState(randomUUID);
  function stage(tool: string, args: object) {
    action.run(async () => {
      const response = await client.request<PluginActivity>('/plugins/lapse/actions', {
        method: 'POST',
        body: { tool, args, requestId: key },
      });
      setKey(randomUUID());
      router.push({ pathname: '/plugin-action/[id]', params: { id: response.id } });
    });
  }
  return { action, stage };
}

export function NewItem({
  prompt = '',
  categories,
  expiration = false,
}: {
  prompt?: string;
  categories: { id: number; name: string }[];
  expiration?: boolean;
}) {
  const { prefs } = useJarvis();
  const { action, stage } = useStage();
  const [name, setName] = useState(
    prompt
      .replace(
        /^(please |tolong )?(remind me( to)?|ingatkan( saya| aku| gw| gue)?( untuk)?|(create|add|buat|tambah)( a)?( lapse)? (reminder|event|pengingat|acara))\s*/i,
        '',
      )
      .replace(/\s+((on )?\d{4}-\d\d-\d\d|next month|bulan depan|tomorrow|besok)( at \d\d:\d\d)?[.!]?$/i, '')
      .trim(),
  );
  const [date, setDate] = useState(prompt.match(/\b\d{4}-\d\d-\d\d\b/)?.[0] ?? '');
  const [time, setTime] = useState(prompt.match(/\b\d\d:\d\d\b/)?.[0] ?? '');
  const [allDay, setAllDay] = useState(!time);
  const [category, setCategory] = useState<number>();
  const zone = prefs.profile.timezone;
  if (!categories.length) return <Notice text="Create a matching category in Lapse first." />;
  return (
    <View style={{ gap: 12 }}>
      <Field label="Name" value={name} onChangeText={setName} maxLength={100} />
      <Field
        label={expiration ? 'Expiry date' : 'Which day?'}
        placeholder="YYYY-MM-DD"
        value={date}
        onChangeText={setDate}
        maxLength={10}
      />
      {!!date && !dateValid(date) && <Copy tone="muted">Use a calendar date in YYYY-MM-DD format.</Copy>}
      {!expiration && (
        <>
          <Toggle label="All day" value={allDay} onChange={setAllDay} />
          {!allDay && <Field label="Start time (HH:mm)" value={time} onChangeText={setTime} maxLength={5} />}
          <Copy tone="muted">{zone} · Reminder at the start</Copy>
        </>
      )}
      <Label>Lapse category</Label>
      {categories.map((c) => (
        <Option key={c.id} label={c.name} selected={category === c.id} onPress={() => setCategory(c.id)} />
      ))}
      {!!action.error && <Notice danger text={action.error} />}
      <Button
        label="Review in JARVIS"
        disabled={
          action.busy ||
          !name.trim() ||
          !dateValid(date) ||
          !category ||
          (!expiration && !allDay && !validTime(time))
        }
        onPress={() =>
          stage(expiration ? 'lapse.items.create' : 'lapse.events.create', {
            itemName: name.trim(),
            mcId: category,
            ...(expiration
              ? { expiryType: 'ONCE', expiryDate: date }
              : {
                  event: { startDate: date, allDay, timezone: zone, ...(!allDay && { startTime: time }) },
                  reminderTimes: [0],
                }),
          })
        }
      />
    </View>
  );
}

function EditItem({ item, details }: { item: PluginItem; details: PluginDetails }) {
  const { action, stage } = useStage();
  const router = useRouter();
  const [name, setName] = useState(item.name);
  const [date, setDate] = useState(item.event?.startDate || '');
  const [time, setTime] = useState(item.event?.startTime || '');
  const target = { itemId: item.id, version: item.version, expectedName: item.name };
  const allowed = (scope: string) => details.permissions.some((p) => p.scope === scope && p.granted);
  const changed =
    item.event && item.reschedulable && (date !== item.event.startDate || time !== (item.event.startTime || ''));
  return (
    <View style={{ gap: 14 }}>
      <Copy weight="bold">{item.name}</Copy>
      <Copy tone="muted">
        {[item.category, item.effectiveExpiryDate, item.event?.startTime, item.event?.timezone]
          .filter(Boolean)
          .join(' · ')}
      </Copy>
      {allowed('items:update') && (
        <>
          <Field label="Name" value={name} onChangeText={setName} maxLength={100} />
          {item.event &&
            (item.reschedulable ? (
              <>
                <Field label="Event date (YYYY-MM-DD)" value={date} onChangeText={setDate} />
                {!item.event.allDay && <Field label="Start time (HH:mm)" value={time} onChangeText={setTime} />}
              </>
            ) : (
              <Notice text="Reschedule recurring or multi-hour events in Lapse to preserve their full schedule." />
            ))}
          <Button
            label="Review changes"
            disabled={
              action.busy ||
              !name.trim() ||
              (!changed && name.trim() === item.name) ||
              (!!changed && (!dateValid(date) || (!item.event?.allDay && !validTime(time))))
            }
            onPress={() =>
              stage('lapse.items.update', {
                ...target,
                ...(name.trim() !== item.name && { itemName: name.trim() }),
                ...(changed &&
                  item.event && {
                    event: { ...item.event, startDate: date, ...(!item.event.allDay && { startTime: time }) },
                  }),
              })
            }
          />
        </>
      )}
      {allowed('items:renew') && item.canRenew && item.effectiveExpiryDate && (
        <>
          <Field label="Extend until (YYYY-MM-DD)" value={date} onChangeText={setDate} />
          <Button
            kind="outline"
            label="Review renewal"
            disabled={action.busy || !dateValid(date) || date <= item.effectiveExpiryDate}
            onPress={() =>
              stage('lapse.items.renew', {
                ...target,
                expected_expiry_date: item.effectiveExpiryDate,
                new_expiry_date: date,
              })
            }
          />
        </>
      )}
      {allowed('items:delete') && (
        <Button
          kind="danger"
          label="Review deletion"
          disabled={action.busy}
          onPress={() => stage('lapse.items.delete', target)}
        />
      )}
      {!!action.error && <Notice danger text={action.error} />}
      <Button kind="quiet" label="Manage permissions" onPress={() => router.push('/integration/lapse')} />
    </View>
  );
}
export function LapseEditor() {
  const { itemId } = useLocalSearchParams<{ itemId?: string }>();
  const { client } = useJarvis();
  const [expiration, setExpiration] = useState(false);
  const result = useAiResource(
    useCallback(async () => {
      const details = await client.request<PluginDetails>('/plugins/lapse');
      if (!details.connected || details.mode !== 'live') return null;
      const data = await client.request<PluginActivity>('/plugins/lapse/actions', {
        method: 'POST',
        body: {
          requestId: randomUUID(),
          ...(itemId
            ? { tool: 'lapse.items.get', args: { itemId } }
            : { tool: 'lapse.categories', args: { kind: expiration ? 'EXPIRATION' : 'EVENT' } }),
        },
      });
      return { details, result: data.result, expiration, itemId };
    }, [client, itemId, expiration]),
    true,
  );
  const data = result.data;
  const current = data?.result?.items[0];
  return (
    <Screen full>
      <PageHeading title={itemId ? 'Lapse item' : 'Add to Lapse'} back={<BackButton fallback="/settings" />} />
      {!itemId && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 16 }}>
          <Button label="Reminder" kind={expiration ? 'quiet' : 'outline'} onPress={() => setExpiration(false)} />
          <Button label="Expiration" kind={expiration ? 'outline' : 'quiet'} onPress={() => setExpiration(true)} />
        </View>
      )}
      {result.error ? (
        <DataError message={result.error} retry={result.retry} />
      ) : data === undefined || (data && (data.expiration !== expiration || data.itemId !== itemId)) ? (
        <LoadingView />
      ) : data && itemId && current?.id === itemId ? (
        <EditItem key={current.version} item={current} details={data.details} />
      ) : data?.result?.categories ? (
        <NewItem key={String(expiration)} categories={data.result.categories} expiration={expiration} />
      ) : (
        <DataError message="Check Lapse access or refresh this record." retry={result.retry} />
      )}
    </Screen>
  );
}
