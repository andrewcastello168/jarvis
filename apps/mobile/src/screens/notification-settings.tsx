import { useCallback, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import type { AccountPreferences } from '../account';
import { syncPush, type PushRegistration } from '../push-platform';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Field, Notice, Option, SectionHeading } from '../ui';
import { DeliveryFields, validTime, Toggle } from './profile-fields';
import { useAiResource } from './ai';

type Preferences = AccountPreferences['notifications'];
type Delivery = {
  mode: 'disabled' | 'mock' | 'expo'; activeDevices: number; briefingLocalTime: string; briefingAiAvailable: boolean;
  latestAttempt: { state: 'queued' | 'submitted' | 'accepted' | 'failed' | 'ambiguous' | 'cancelled'; mode: 'mock' | 'expo' } | null;
};
const deliveryLabels = {
  queued: 'Queued', submitted: 'Submitted to the provider', accepted: 'Accepted by the push provider',
  failed: 'Delivery failed', ambiguous: 'Delivery could not be confirmed', cancelled: 'Delivery cancelled',
};
type Times = Pick<Preferences, 'quietStart' | 'quietEnd'>;

export function NotificationSettings() {
  const { account, client, online, savePreferences } = useJarvis();
  const action = useAction();
  const [registration, setRegistration] = useState<PushRegistration>();
  const owner = account?.user.id;
  const prefs = account?.preferences.notifications;
  const push = !!prefs?.push;
  const status = useAiResource(useCallback(() => client.request<Delivery>('/notifications/delivery'), [client]));
  const { retry } = status;

  if (!owner || !prefs) return null;
  const save = (values: Partial<Preferences>) => action.run(async () => { await savePreferences({ notifications: values }); retry(); });
  const enable = () => action.run(async () => {
    setRegistration(await syncPush({ client, owner, enabled: true }, true));
    retry();
  });
  const canEnable = Platform.OS !== 'web' && push && online && status.data?.mode !== 'disabled';
  const latestAttempt = status.data?.latestAttempt;
  return <View style={styles.stack}>
    <SectionHeading title="Schedule" />
    <Toggle label="Daily briefing" value={prefs.briefing} onChange={briefing => save({ briefing })} />
    <BriefingSchedule retry={retry} />
    <SectionHeading title="Quiet hours" />
    <Option label="Skip notifications for quiet briefings" selected={prefs.skipQuietBriefing} onPress={() => save({ skipQuietBriefing: !prefs.skipQuietBriefing })} />
    <Schedule initial={prefs} save={save} busy={action.busy || !online} />
    <Copy tone="muted">Give quiet hours the same start and end time to turn them off.</Copy>
    <SectionHeading title="Alerts" />
    <Option label="High-relevance Radar alerts" selected={prefs.radarAlerts} onPress={() => save({ radarAlerts: !prefs.radarAlerts })} />
    <Option label="Personal insights" selected={prefs.personalInsights} onPress={() => save({ personalInsights: !prefs.personalInsights })} />
    <Copy tone="muted">Daily limit for Radar alerts and insights</Copy>
    <View style={styles.choices}>
      {[0, 1, 2, 3, 4].map(count => <Option key={count} label={`${count} ${count === 1 ? 'alert' : 'alerts'}`}
        selected={prefs.maxDailyAlerts === count} onPress={() => save({ maxDailyAlerts: count })} />)}
    </View>
    {status.data?.briefingAiAvailable && <>
      <SectionHeading title="Briefing AI" />
      <Option label="Allow AI to select briefing excerpts" selected={prefs.briefingAiConsent} onPress={() => save({ briefingAiConsent: !prefs.briefingAiConsent })} />
      <Copy tone="muted">The configured AI provider receives public snippets and match categories. Personal notes and project titles stay in JARVIS.</Copy>
    </>}
    <SectionHeading title="Device delivery" />
    <Toggle label="Push notifications" value={prefs.push} onChange={() => {
      setRegistration(undefined);
      save({ push: !prefs.push });
    }} />
    <Option label="Show public Radar titles on the lock screen" selected={prefs.lockScreenPreview} onPress={() => save({ lockScreenPreview: !prefs.lockScreenPreview })} />
    {Platform.OS === 'web' && <Notice text="Web supports the in-app notification center. Enable push on a supported native build." />}
    {status.data?.mode === 'mock' && <Notice text="Mock delivery records simulated tickets and receipts without sending a push." />}
    {status.data?.mode === 'disabled' && <Notice text="Push delivery is disabled on this server." />}
    {!!status.error && <Notice danger text={status.error} />}
    {!!status.data?.activeDevices && <Copy tone="muted">{status.data.activeDevices} registered {status.data.activeDevices === 1 ? 'device' : 'devices'}</Copy>}
    {latestAttempt && <Copy tone="muted">{latestAttempt.mode === 'mock' ? 'Simulated · ' : ''}{deliveryLabels[latestAttempt.state]}</Copy>}
    {canEnable && <Button label="Enable on this device" disabled={action.busy} kind="outline" onPress={enable} />}
    {registration === 'registered' && <Notice text="This device is registered for notifications." />}
    {registration === 'unavailable' && <Notice text="Push setup is unavailable on this build or server." />}
    {registration === 'denied' && <>
      <Notice text="This device has denied notification permission." />
      <Button label="Open device settings" kind="quiet" onPress={() => action.run(() => Linking.openSettings())} />
    </>}
    {registration === 'not_requested' && <Notice text="Waiting for permission on this device." />}
    {!!action.error && <Notice danger text={action.error} />}
  </View>;
}

function BriefingSchedule({ retry }: { retry: () => void }) {
  const { account, online, saveProfile, savePreferences } = useJarvis();
  const action = useAction();
  const current = account!.preferences.notifications.briefingTime;
  const { timezone, timezoneAuto } = account!.profile;
  const [time, setTime] = useState(current);
  const [zone, setZone] = useState({ timezone, timezoneAuto });
  const changedZone = zone.timezone !== timezone || zone.timezoneAuto !== timezoneAuto;
  return <View style={styles.stack}>
    <DeliveryFields time={time} setTime={setTime} zone={zone} change={setZone} />
    <Button label={action.busy ? 'Saving…' : 'Save delivery time'} kind="outline"
      disabled={!online || action.busy || !validTime(time) || !changedZone && current === time}
      onPress={() => action.run(async () => {
        if (changedZone) await saveProfile(zone);
        if (current !== time) await savePreferences({ notifications: { briefingTime: time } });
        retry();
      })} />
    {!!action.error && <Notice danger text={action.error} />}
  </View>;
}

function Schedule({ initial, save, busy }: { initial: Times; save: (value: Times) => void; busy: boolean }) {
  const [start, setStart] = useState(initial.quietStart);
  const [end, setEnd] = useState(initial.quietEnd);
  const changed = start !== initial.quietStart || end !== initial.quietEnd;
  const valid = [start, end].every(value => validTime(value));
  return <View style={styles.stack}>
    <View style={styles.choices}>
      <View style={styles.input}><Field label="Quiet hours start" value={start} onChangeText={setStart} maxLength={5} autoCorrect={false} /></View>
      <View style={styles.input}><Field label="Quiet hours end" value={end} onChangeText={setEnd} maxLength={5} autoCorrect={false} /></View>
    </View>
    <Button label="Save quiet hours" kind="outline" disabled={!valid || !changed || busy}
      onPress={() => save({ quietStart: start, quietEnd: end })} />
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  input: { flexGrow: 1, flexBasis: 122 },
});
