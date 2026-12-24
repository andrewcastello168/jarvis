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

export function NotificationSettings({ schedule = false }: {schedule?: boolean}) {
  const { account, client, online, savePreferences } = useJarvis();
  const action = useAction();
  const [details,setDetails]=useState(false);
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
  if (schedule) return <View style={styles.stack}>
    <SectionHeading title="Schedule" />
    <BriefingSchedule retry={retry} />

    <Toggle label="Push notifications" value={prefs.push} onChange={value => {
      action.run(async () => {
        await savePreferences({notifications:{push:value}});
        if (value && Platform.OS !== 'web') setRegistration(await syncPush({client,owner,enabled:true},true));
        retry();
      });
    }} />
    <Copy tone="muted">Briefings stay in the app when push is off.</Copy>
    {Platform.OS === 'web' && <Copy tone="muted">Push delivery requires a supported phone.</Copy>}
    {registration === 'denied' && <Notice text="Allow notifications in device settings to receive push." />}
    {registration === 'unavailable' && <Notice text="Push is unavailable on this device or server." />}
    {!!action.error && <Notice text={action.error} danger />}
  </View>;
  return <View style={styles.stack}>
    <Toggle label="Push notifications" value={push} onChange={value=>action.run(async()=>{
      await savePreferences({notifications:{push:value}});
      if(value&&Platform.OS!=='web')setRegistration(await syncPush({client,owner,enabled:true},true));
      retry();
    })}/>
    <Toggle label="Daily briefing" value={prefs.briefing} onChange={briefing=>save({briefing})}/>
    <Toggle label="Lapse reminder alerts" value={prefs.reminders} onChange={reminders=>save({reminders})}/>
    <Toggle label="New stories" value={prefs.radarAlerts} onChange={radarAlerts=>save({radarAlerts})}/>
    <Button kind="quiet" label={details?'Fewer options':'Quiet hours and delivery'} expanded={details} onPress={()=>setDetails(!details)}/>
    {details && <>
    <SectionHeading title="Quiet hours" />
    <Option label="Skip notifications for quiet briefings" selected={prefs.skipQuietBriefing} onPress={() => save({ skipQuietBriefing: !prefs.skipQuietBriefing })} />
    <Schedule initial={prefs} save={save} busy={action.busy || !online} />
    <Copy tone="muted">Give quiet hours the same start and end time to turn them off.</Copy>
    <SectionHeading title="Alerts" />

    <Option label="Personal insights" selected={prefs.personalInsights} onPress={() => save({ personalInsights: !prefs.personalInsights })} />
    <Copy tone="muted">Daily limit for alerts, monitors and insights</Copy>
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
    <Option label="Show public Radar titles on the lock screen" selected={prefs.lockScreenPreview} onPress={() => save({ lockScreenPreview: !prefs.lockScreenPreview })} />
    {Platform.OS === 'web' && <Notice text="Web supports the in-app notification center. Enable push on a supported native build." />}
    {status.data?.mode === 'mock' && <Notice text="Mock delivery records simulated tickets and receipts without sending a push." />}
    {status.data?.mode === 'disabled' && <Notice text="Push delivery is disabled on this server." />}
    {!!status.error && <Notice danger text={status.error} />}
    {!!status.data?.activeDevices && <Copy tone="muted">{status.data.activeDevices} registered {status.data.activeDevices === 1 ? 'device' : 'devices'}</Copy>}
    {latestAttempt && <Copy tone="muted">{latestAttempt.mode === 'mock' ? 'Simulated · ' : ''}{deliveryLabels[latestAttempt.state]}</Copy>}
    </>}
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
  const { account, online, savePreferences } = useJarvis();
  const action = useAction();
  const current = account!.preferences.notifications.briefingTime;
  const { timezone, timezoneAuto } = account!.profile;
  const enabled = account!.preferences.notifications.briefing;
  const [active, setActive] = useState(enabled);
  const [time, setTime] = useState(current);
  const { client } = useJarvis();
  const latest = useAiResource(useCallback(() => client.request<{ nextAt: string | null; schedulerEnabled: boolean }>('/briefings/latest'), [client]));
  const cancel = () => { setActive(enabled); setZone({ timezone, timezoneAuto }); setTime(current); };
  const [zone, setZone] = useState({ timezone, timezoneAuto });
  const changedZone = zone.timezone !== timezone || zone.timezoneAuto !== timezoneAuto;
  return <View style={styles.stack}>
    <Toggle label="Daily briefing" value={active} onChange={setActive} />
    {active && <DeliveryFields time={time} setTime={setTime} zone={zone} change={setZone} />}
    {active && enabled && latest.data?.nextAt && !changedZone && time === current &&
      <Copy tone="accent" weight="semibold">{latest.data.schedulerEnabled ? 'Next scheduled' : 'Preferred time'} · {new Intl.DateTimeFormat(undefined, {
        month: 'short', day: 'numeric', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', timeZone: timezone,
      }).format(new Date(latest.data.nextAt))} · {timezone.replaceAll('_', ' ')}</Copy>}
    <Button label={action.busy ? 'Saving…' : !active ? 'Disable daily briefing' : 'Save delivery time'} kind={active !== enabled || changedZone || current !== time ? 'primary' : 'outline'}
      disabled={!online || action.busy || active && !validTime(time) || active === enabled && (!active || !changedZone && current === time)}
      onPress={() => action.run(async () => {
        await savePreferences({ ...(active && {deliveryZone:zone.timezone}), notifications: { briefing: active, briefingTime: active ? time : current } });
        if (!active) { setTime(current); setZone({ timezone, timezoneAuto }); }
        else setZone({ ...zone, timezoneAuto:false });
        latest.retry();
        retry();
      })} />
    {(active !== enabled || changedZone || current !== time) && <Button label="Cancel" kind="quiet" disabled={action.busy} onPress={cancel} />}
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
