import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Goal, Interest } from '../account';
import { languages } from '../data';
import { Target } from '../icons';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Field, Notice, Option, PageHeading, Row, Screen, StateView } from '../ui';

export function ProfileEditor() {
  const router = useRouter();
  const { account, saveProfile } = useJarvis();
  const action = useAction();
  const profile = account?.profile;
  const [name, setName] = useState(profile?.displayName ?? '');
  const [occupation, setOccupation] = useState(profile?.occupation ?? '');
  const [description, setDescription] = useState(profile?.description ?? '');
  const [timezone, setTimezone] = useState(profile?.timezone ?? 'UTC');
  const [language, setLanguage] = useState(profile?.language ?? 'English');
  return <Screen full>
    <PageHeading title="Edit profile" back={<BackButton />} />
    <View style={styles.form}>
      <Field label="Preferred name" value={name} onChangeText={setName} maxLength={64} />
      <Field label="Occupation" value={occupation} onChangeText={setOccupation} maxLength={120} />
      <Field label="About you" value={description} onChangeText={setDescription} maxLength={1000} multiline />
      <Field label="Timezone" value={timezone} onChangeText={setTimezone} autoCapitalize="none" autoCorrect={false} />
      <Copy weight="bold">Preferred language</Copy>
      <View style={styles.options}>{languages.map(label => <Option key={label} label={label} selected={language === label} onPress={() => setLanguage(label)} />)}</View>
      {!!action.error && <Notice danger text={action.error} />}
      <Button label={action.busy ? 'Saving…' : 'Save profile'} disabled={action.busy || !name.trim() || !timezone.trim()}
        onPress={() => action.run(async () => {
          await saveProfile({ displayName: name, occupation: occupation.trim() || null, description: description.trim() || null, language, timezone });
          if (router.canGoBack()) router.back();
          else router.replace('/personal');
        })} />
    </View>
  </Screen>;
}

const priorities = [1, 2, 3, 4, 5];
const statuses = ['active', 'paused', 'completed'] as const;
const statusLabels = { active: 'Active', paused: 'Paused', completed: 'Completed' };

function Priority({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return <>
    <Copy weight="bold">Priority</Copy>
    <View style={styles.options}>{priorities.map(item => <Option key={item} label={String(item)} selected={item === value} onPress={() => onChange(item)} />)}</View>
  </>;
}

function ItemActions({ label, busy, error, invalid, onSave, onRemove, onCancel }: {
  label: string; busy: boolean; error: string; invalid: boolean; onSave: () => void; onRemove?: () => void; onCancel: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return <>
    {!!error && <Notice danger text={error} />}
    <Button label={busy ? 'Please wait…' : `Save ${label}`} disabled={busy || invalid} onPress={onSave} />
    {onRemove && <Button label={confirm ? `Confirm remove ${label}` : `Remove ${label}`} kind="outline" disabled={busy}
      onPress={() => { if (confirm) onRemove(); else setConfirm(true); }} />}
    <Button label="Cancel" kind="quiet" disabled={busy} onPress={onCancel} />
  </>;
}

function InterestForm({ initial, close }: { initial?: Interest; close: () => void }) {
  const { saveInterest, removeItem } = useJarvis();
  const action = useAction();
  const [topic, setTopic] = useState(initial?.topic ?? '');
  const [priority, setPriority] = useState(initial?.priority ?? 3);
  const [active, setActive] = useState(initial?.active ?? true);
  return <View style={styles.form}>
    <Field label="Interest topic" value={topic} onChangeText={setTopic} maxLength={80} />
    <Priority value={priority} onChange={setPriority} />
    {initial && <Option label="Active interest" selected={active} onPress={() => setActive(value => !value)} />}
    <ItemActions label="interest" busy={action.busy} error={action.error} invalid={!topic.trim()} onCancel={close}
      onSave={() => action.run(async () => { await saveInterest({ topic, priority, active }, initial?.id); close(); })}
      onRemove={initial ? () => action.run(async () => { await removeItem('interests', initial.id); close(); }) : undefined} />
  </View>;
}

export function InterestsEditor() {
  const { account } = useJarvis();
  const [editing, setEditing] = useState<Interest | 'new' | null>(null);
  return <Screen full>
    <PageHeading title="Interests" description="Choose which topics you want to keep in view." back={<BackButton />} />
    {editing ? <InterestForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing} close={() => setEditing(null)} /> : <>
      {account?.interests.map(item => <Row key={item.id} icon={Target} title={item.topic}
        subtitle={`Priority ${item.priority} · ${item.active ? 'Active' : 'Inactive'}`} onPress={() => setEditing(item)} />)}
      {!account?.interests.length && <StateView icon={Target} title="Make room for curiosity." description="Add an interest to build your personal profile." />}
      <Button label="Add interest" onPress={() => setEditing('new')} style={styles.add} />
    </>}
  </Screen>;
}

function GoalForm({ initial, close }: { initial?: Goal; close: () => void }) {
  const { saveGoal, removeItem } = useJarvis();
  const action = useAction();
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [priority, setPriority] = useState(initial?.priority ?? 3);
  const [status, setStatus] = useState<Goal['status']>(initial?.status ?? 'active');
  const [date, setDate] = useState(initial?.targetDate ?? '');
  return <View style={styles.form}>
    <Field label="Goal title" value={title} onChangeText={setTitle} maxLength={120} />
    <Field label="Description" value={description} onChangeText={setDescription} maxLength={1000} multiline />
    <Field label="Target date" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} maxLength={10} />
    <Priority value={priority} onChange={setPriority} />
    <Copy weight="bold">Status</Copy>
    <View style={styles.options}>{statuses.map(item => <Option key={item} label={statusLabels[item]} selected={item === status} onPress={() => setStatus(item)} />)}</View>
    <ItemActions label="goal" busy={action.busy} error={action.error} invalid={!title.trim()} onCancel={close}
      onSave={() => action.run(async () => {
        await saveGoal({ title, description: description.trim() || null, priority, status, targetDate: date.trim() || null }, initial?.id);
        close();
      })}
      onRemove={initial ? () => action.run(async () => { await removeItem('goals', initial.id); close(); }) : undefined} />
  </View>;
}

export function GoalsEditor() {
  const { account } = useJarvis();
  const [editing, setEditing] = useState<Goal | 'new' | null>(null);
  return <Screen full>
    <PageHeading title="Goals" description="Keep track of what you want to work toward." back={<BackButton />} />
    {editing ? <GoalForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing} close={() => setEditing(null)} /> : <>
      {account?.goals.map(item => <Row key={item.id} icon={Target} title={item.title}
        subtitle={`${statusLabels[item.status]} · Priority ${item.priority}${item.targetDate ? ` · ${item.targetDate}` : ''}`} onPress={() => setEditing(item)} />)}
      {!account?.goals.length && <StateView icon={Target} title="Choose what matters." description="Add a goal you want JARVIS to keep in view." />}
      <Button label="Add goal" onPress={() => setEditing('new')} style={styles.add} />
    </>}
  </Screen>;
}

const styles = StyleSheet.create({ form: { gap: 14 }, options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, add: { marginTop: 18 } });
