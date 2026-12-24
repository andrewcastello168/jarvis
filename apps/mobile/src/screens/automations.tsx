import type { PluginActivity } from '../plugin';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useAction, useJarvis } from '../state';
import {
  BackButton,
  Button,
  Copy,
  Field,
  Label,
  LoadingView,
  Notice,
  Option,
  PageHeading,
  Row,
  Screen,
  Sheet,
} from '../ui';
import { useAiResource } from './ai';
import { DataError } from './discovery';
import { validTime } from './profile-fields';

type Task = {
  id: string;
  kind: 'topic' | 'lapse';
  watchId: string | null;
  topic: string | null;
  enabled: boolean;
  time: string;
  weekday: number | null;
  nextAt: string;
};
type Run = {
  task: string;
  at: string;
  status: 'running' | 'permission' | 'failed' | 'notified' | 'quiet' | 'muted';
};
type Tasks = {
  available?: boolean;
  upcoming?: PluginActivity['result'];
  items: Task[];
  watches: { id: string; topic: string }[];
  runs: Run[];
  canRead: boolean;
  heartbeat: string | null;
  enabled: boolean;
};
const outcomes = {
  running: 'Checking',
  permission: 'Access needed',
  failed: 'Check failed',
  notified: 'Added to inbox',
  quiet: 'No updates',
  muted: 'Alerts muted',
};
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const taskName = (task?: Task) =>
  !task ? 'Monitor' : task.kind === 'lapse' ? 'Lapse reminders' : task.topic || 'Followed topic';
export function localWhen(date: string, zone: string) {
  return new Date(date).toLocaleString(undefined, {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
export function useMonitors() {
  const { client } = useJarvis();
  return useAiResource(
    useCallback(() => client.request<Tasks>('/automations'), [client]),
    true,
  );
}

export function Automations() {
  const { client, account, prefs } = useJarvis();
  const router = useRouter();
  const action = useAction();
  const result = useMonitors();
  const data = result.data;
  const [show, setShow] = useState(false);
  const [selection, setSelection] = useState('');
  const [time, setTime] = useState('');
  const [weekday, setWeekday] = useState<number | null>(null);
  const [remove, setRemove] = useState<Task>();
  const zone = prefs.profile.timezone;
  const alertsEnabled =
    selection === 'lapse'
      ? account?.preferences.notifications.reminders
      : account?.preferences.notifications.radarAlerts;
  const choices = data?.watches.filter((w) => !data.items.some((t) => t.watchId === w.id)) ?? [];
  const hasLapse = data?.canRead && !data.items.some((t) => t.kind === 'lapse');
  const alerts = account?.preferences.notifications;
  const mutate = (id: string, enabled?: boolean) =>
    action.run(async () => {
      await client.request(
        '/automations/' + id,
        enabled === undefined ? { method: 'DELETE' } : { method: 'PATCH', body: { enabled } },
      );
      setRemove(undefined);
      result.retry();
    });
  return (
    <Screen full>
      <PageHeading title="Automations" back={<BackButton fallback="/settings" />} />
      <View style={{ gap: 16 }}>
        {result.error ? (
          <DataError message={result.error} retry={result.retry} />
        ) : !data ? (
          <LoadingView />
        ) : data.available === false ? (
          <>
            <Notice text="Automations need a server update. Ask the workspace owner to finish setup." />
            <Button label="Check again" kind="outline" onPress={result.retry} />
          </>
        ) : (
          <>
            <Copy tone="muted">
              Check a followed topic for new articles or look ahead to today and tomorrow in Lapse. All times use{' '}
              {zone}.
            </Copy>
            {(!data.enabled || !data.heartbeat || Date.now() - Date.parse(data.heartbeat) > 600000) && (
              <Notice text="Automatic checks haven’t been confirmed recently. Your schedule is saved even if a check is delayed." />
            )}
            {data.items.map((t) => (
              <View key={t.id} style={{ gap: 6 }}>
                <Row
                  title={taskName(t)}
                  subtitle={
                    (t.weekday === null ? 'Daily' : weekdays[t.weekday]) +
                    ' · ' +
                    t.time +
                    ' · ' +
                    (t.enabled ? 'Next ' + localWhen(t.nextAt, zone) : 'Paused')
                  }
                />
                {t.enabled && !(t.kind === 'topic' ? alerts?.radarAlerts : alerts?.reminders) && (
                  <Copy tone="muted">Inbox alerts are off for this monitor.</Copy>
                )}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    disabled={action.busy}
                    label={t.enabled ? 'Pause' : 'Resume'}
                    kind="outline"
                    onPress={() => mutate(t.id, !t.enabled)}
                  />
                  <Button disabled={action.busy} label="Delete" kind="quiet" onPress={() => setRemove(t)} />
                </View>
              </View>
            ))}
            {show ? (
              <View style={{ gap: 12 }}>
                <Label>What to check</Label>
                {hasLapse && (
                  <Option
                    label="Lapse reminders"
                    selected={selection === 'lapse'}
                    onPress={() => setSelection('lapse')}
                  />
                )}
                {choices.map((w) => (
                  <Option
                    key={w.id}
                    label={w.topic}
                    selected={selection === w.id}
                    onPress={() => setSelection(w.id)}
                  />
                ))}
                {selection && !alertsEnabled && (
                  <Copy tone="muted">
                    Results will appear in Recent checks. Enable{' '}
                    {selection === 'lapse' ? 'Lapse reminder alerts' : 'New stories'} in Notifications to get
                    alerts.
                  </Copy>
                )}
                <Field label="Check time (HH:mm)" value={time} maxLength={5} onChangeText={setTime} />
                <Option label="Every day" selected={weekday === null} onPress={() => setWeekday(null)} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {weekdays.map((name, i) => (
                    <Button
                      kind={weekday === i ? 'primary' : 'quiet'}
                      label={name.slice(0, 3)}
                      accessibilityLabel={'Every ' + name}
                      selected={weekday === i}
                      key={name}
                      onPress={() => setWeekday(i)}
                    />
                  ))}
                </View>
                <Button
                  label="Create monitor"
                  disabled={action.busy || !validTime(time) || !selection}
                  onPress={() =>
                    action.run(async () => {
                      await client.request('/automations', {
                        method: 'POST',
                        body: {
                          time,
                          weekday,
                          ...(selection === 'lapse' ? { kind: 'lapse' } : { kind: 'topic', watchId: selection }),
                        },
                      });
                      setShow(false);
                      setSelection('');
                      result.retry();
                    })
                  }
                />
                <Button label="Cancel" kind="quiet" onPress={() => setShow(false)} />
              </View>
            ) : choices.length || hasLapse ? (
              <Button label="New monitor" onPress={() => setShow(true)} />
            ) : (
              <Row
                title="Follow more topics"
                subtitle="Each topic can have one monitor."
                onPress={() => router.push('/radar?view=Explore')}
              />
            )}
            {!data.canRead && <Row title="Connect Lapse" onPress={() => router.push('/integration/lapse')} />}
            <Row
              title="Notification preferences"
              subtitle="Choose which checks may alert you."
              onPress={() => router.push('/preference/notifications')}
            />
            <Label>Recent checks</Label>
            <View style={{ gap: 8 }}>
              {!data.runs.length && (
                <Copy tone="muted">Results will appear after your first scheduled check.</Copy>
              )}
              {data.runs.map((r) => (
                <Row
                  key={r.task + r.at}
                  title={taskName(data.items.find((t) => t.id === r.task))}
                  subtitle={localWhen(r.at, zone) + ' · ' + outcomes[r.status]}
                />
              ))}
            </View>
          </>
        )}
        {!!action.error && <Notice danger text={action.error} />}
        {remove && (
          <Sheet title={'Delete ' + taskName(remove) + '?'} close={() => setRemove(undefined)}>
            <Copy>The monitor and its history will be removed. Your topics and Lapse items stay unchanged.</Copy>
            {!!action.error && <Notice danger text={action.error} />}
            <Button
              kind="danger"
              label="Delete monitor"
              disabled={action.busy}
              onPress={() => mutate(remove.id)}
            />
            <Button kind="quiet" label="Cancel" onPress={() => setRemove(undefined)} />
          </Sheet>
        )}
      </View>
    </Screen>
  );
}

type Session = { id: string; label: string | null; expiresAt: string; current: boolean };
export function Sessions() {
  const { client, prefs } = useJarvis();
  const result = useAiResource(useCallback(() => client.request<Session[]>('/auth/sessions'), [client]));
  const action = useAction();
  return (
    <Screen full>
      <PageHeading title="Sessions" back={<BackButton fallback="/settings" />} />
      {result.error ? (
        <DataError message={result.error} retry={result.retry} />
      ) : !result.data ? (
        <LoadingView />
      ) : (
        result.data.map((s) => (
          <View key={s.id}>
            <Row
              title={s.label || 'JARVIS'}
              subtitle={
                (s.current ? 'This device · ' : '') + 'Expires ' + localWhen(s.expiresAt, prefs.profile.timezone)
              }
            />
            {!s.current && (
              <Button
                label="Sign out this session"
                disabled={action.busy}
                kind="outline"
                onPress={() =>
                  action.run(async () => {
                    await client.request('/auth/sessions/' + s.id, { method: 'DELETE' });
                    result.retry();
                  })
                }
              />
            )}
          </View>
        ))
      )}
      {!!action.error && <Notice danger text={action.error} />}
    </Screen>
  );
}
