import { useCallback, useEffect, useState } from 'react';
import { Keyboard, ScrollView, Pressable, StyleSheet, View } from 'react-native';
import type { OccupationStatus } from '../account';
import { Check, Clock3, ChevronRight, Earth } from '../icons';
import { useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Field, IconButton, LoadingView, Notice, useTactile } from '../ui';
import { useAiResource } from './ai';

const occupations: Record<OccupationStatus, [string, string, string]> = {
  working: ['Working professional', 'Job title', 'Software Engineer'],
  student: ['Student', 'Field of study', 'Computer Science'],
  self_employed: ['Self-employed / Entrepreneur', 'Business or profession', 'Photographer'],
  seeking: ['Looking for work', 'Desired role', 'Product Designer'],
  other: ['Other', 'Personal background', 'What you spend time on'],
};

export function BackgroundFields({ status, setStatus, detail, setDetail }: {
  status: OccupationStatus; setStatus: (value: OccupationStatus) => void;
  detail: string; setDetail: (value: string) => void;
}) {
  const { client, online, colors } = useJarvis();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<{ term: string; names: string[]; failed?: boolean }>();
  const [name, label, example] = occupations[status];
  const term = editing ? detail.trim() : '';
  useEffect(() => {
    if (term.length < 2 || !online) return;
    let active = true;
    const timer = setTimeout(() => {
      void client.request<string[]>('/profile/backgrounds?q=' + encodeURIComponent(term)).then(names => {
        if (active) setResult({ term, names });
      }, () => { if (active) setResult({ term, names: [], failed: true }); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [term, client, online]);
  return <>
    <View style={styles.small}>
      <Copy weight="bold">Occupation status</Copy>
      <Button kind="outline" label={name} expanded={open} accessibilityLabel={'Occupation status, ' + name} icon={ChevronRight}
        style={{ backgroundColor: colors.surface, minHeight: 50, justifyContent: 'space-between' }}
        onPress={() => { Keyboard.dismiss(); setEditing(false); setOpen(!open); }} />
      {open && (Object.keys(occupations) as OccupationStatus[]).map(key =>
        <Button key={key} kind="quiet" style={styles.left} label={occupations[key][0]} selected={key === status}
          icon={key === status ? Check : undefined} onPress={() => {
            if (key !== status) { setStatus(key); setDetail(''); }
            setOpen(false);
          }} />)}
    </View>
    <View style={styles.small}>
      <Field label={label} placeholder={example} value={detail} maxLength={120} autoCorrect={false}
        onFocus={() => setOpen(false)} onSubmitEditing={() => setEditing(false)}
        onChangeText={value => { setDetail(value); setEditing(true); }} />
      {term.length >= 2 && online && (result?.term !== term ? <Copy tone="muted">Finding matches…</Copy>
        : result.failed ? <Copy tone="muted">Suggestions unavailable. You can still type your own answer.</Copy>
        : result.names.map(item => <Button key={item} label={item} kind="quiet" style={styles.left}
          onPress={() => { Keyboard.dismiss(); setDetail(item); setEditing(false); }} />))}
    </View>
  </>;
}

export const splitInterests = (text: string) => text.split(',').map(s => s.trim()).filter(Boolean);
export function InterestField({ value, change }: { value: string; change: (text: string) => void }) {
  const { client, online } = useJarvis();
  const [editing, edit] = useState(false);
  const [hits, setHits] = useState<string[]>([]);
  const query = value.split(',').at(-1)?.trim() ?? '';
  useEffect(() => {
    setHits([]);
    if (!editing || !online || query.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      void client.request<{ name: string }[]>('/channels/search?q=' + encodeURIComponent(query))
        .then(rows => { if (current) setHits(rows.slice(0, 4).map(row => row.name)); }, () => {});
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [editing, query, client, online]);
  const items = splitInterests(value);
  return <View style={styles.small}>
    <Field label="Other interests (optional)" placeholder="AI, Photography" value={value} maxLength={972}
      onChangeText={text => { edit(true); change(text); }} onSubmitEditing={() => edit(false)} />
    {editing && hits.map(name => <Button key={name} kind="quiet" style={styles.left} label={name}
      onPress={() => { edit(false); change(value.slice(0, value.lastIndexOf(',') + 1) + (value.includes(',') ? ' ' : '') + name); }} />)}
    {items.length > 12 || items.some(item => item.length > 80)
      ? <Notice danger text="Use up to 12 interests, each 80 characters or fewer." />
      : <Copy tone="muted">Separate interests with commas. You’ll choose what to follow.</Copy>}
  </View>;
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (next: boolean) => void }) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={[styles.switchRow, { borderColor: focused ? colors.accent : 'transparent' }]}
    onPress={() => { tactile(); onChange(!value); }}>
    <Copy weight="semibold" style={{ flex: 1 }}>{label}</Copy>
    <View style={[styles.track, { backgroundColor: value ? colors.accent : colors.raised, alignItems: value ? 'flex-end' : 'flex-start' }]}>
      <View style={[styles.thumb, { backgroundColor: value ? colors.onAccent : colors.muted }]} />
    </View>
  </Pressable>;
}

export function deviceTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
  catch { return 'UTC'; }
}

export type Zone = { timezone: string; timezoneAuto: boolean };
export function TimezonePicker({ zone, change }: { zone: Zone; change: (zone: Zone) => void }) {
  const [open, setOpen] = useState(false);
  return <View style={styles.small}>
    <Copy weight="bold">Time zone</Copy>
    <Button label={zone.timezone.replaceAll('_', ' ')} kind="outline" icon={Earth}
      expanded={open} accessibilityLabel={'Choose time zone, ' + zone.timezone} onPress={() => setOpen(!open)}
      style={{ justifyContent: 'space-between' }} />
    {open ? <ZoneSearch select={next => { Keyboard.dismiss(); change(next); setOpen(false); }} /> :
      <Copy tone="muted">{zone.timezoneAuto ? 'Matches your device' : 'Fixed time zone'}</Copy>}
  </View>;
}

function ZoneSearch({ select }: { select: (next: Zone) => void }) {
  const { client } = useJarvis();
  const [query, setQuery] = useState('');
  const { data, error, retry } = useAiResource(useCallback(() => client.request<string[]>('/profile/timezones'), [client]));
  const term = query.trim().toLowerCase().replace(/ /g, '_');
  const matches = data?.filter(zone => zone.toLowerCase().includes(term));
  return <View style={styles.small}>
    <Field label="Search time zones" value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} placeholder="City or region" />
    <Button label="Use device time zone" kind="quiet" style={styles.left}
      onPress={() => select({ timezone: deviceTimezone(), timezoneAuto: false })} />
    {error ? <><Notice text="Time zones couldn’t load." /><Button kind="quiet" label="Try again" onPress={retry} /></>
      : !matches ? <LoadingView /> : matches.length ? matches.slice(0, 8).map(timezone =>
        <Button label={timezone} key={timezone} kind="quiet" style={styles.left}
          onPress={() => select({ timezone, timezoneAuto: false })} />) : <Copy tone="muted">No matching time zones.</Copy>}
  </View>;
}

export const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function DeliveryFields({ time, setTime, zone, change }: {
  time: string; setTime: (value: string) => void; zone: Zone; change: (zone: Zone) => void;
}) {
  const [picker, setPicker] = useState(false);
  const parts = validTime(time) ? time.split(':') : ['00', '00'];
  return <View style={styles.stack}>
    <Field after={<IconButton icon={Clock3} label={picker ? 'Close time picker' : 'Choose hour and minute'} onPress={() => {
      Keyboard.dismiss(); setPicker(!picker);
    }} />} label="Delivery time (24-hour)" maxLength={5} selectTextOnFocus value={time} placeholder="HH:MM" autoCorrect={false}
      keyboardType="numbers-and-punctuation" onChangeText={value => setTime(/^\d{3,4}$/.test(value) ? value.slice(0, 2) + ':' + value.slice(2) : value)}
      error={!validTime(time) ? 'Enter a time from 00:00 to 23:59.' : undefined} />
    {picker && <View style={{ flexDirection: 'row', gap: space.sm }}>
      {['Hour', 'Minute'].map((label, col) => <View key={label} style={{ flex: 1, gap: 4 }}>
        <Copy tone="muted">{label}</Copy>
        <ScrollView nestedScrollEnabled style={{ height: 154 }} contentOffset={{ x: 0, y: Number(parts[col]) * 48 }}>
          {Array.from({ length: col ? 60 : 24 }, (_, i) => {
            const value = String(i).padStart(2, '0');
            return <Button key={value} label={value} accessibilityLabel={label + ' ' + value}
              selected={parts[col] === value} style={{ height: 48 }} kind={parts[col] === value ? 'primary' : 'quiet'}
              onPress={() => setTime(col ? parts[0] + ':' + value : value + ':' + parts[1])} />;
          })}
        </ScrollView>
      </View>)}
    </View>}
    <TimezonePicker zone={zone} change={change} />
  </View>;
}

const styles = StyleSheet.create({
  left: { justifyContent: 'flex-start' },
  stack: { gap: space.lg },
  small: { gap: space.xs },
  switchRow: { minHeight: 48, paddingHorizontal: 6, borderWidth: 1, borderRadius: 10, flexDirection: 'row', gap: space.md, alignItems: 'center' },
  track: { width: 46, height: 28, borderRadius: 14, justifyContent: 'center', paddingHorizontal: 4 },
  thumb: { width: 20, height: 20, borderRadius: 10 },
});
