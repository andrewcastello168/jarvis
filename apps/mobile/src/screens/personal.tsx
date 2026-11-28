import { useRouter } from 'expo-router';
import { BookOpen, CalendarClock, CircleUserRound, FolderOpen, Plus, Settings2, Target, Trash } from '../icons';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { formatDay } from '../data';
import { type Entry, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Display, Field, IconButton, Label, Notice, PageHeading, Row, Screen, SectionHeading, Segments, StateView, Tag } from '../ui';

const views = ['Overview', 'Memory', 'Projects', 'Timeline'] as const;

function EntryList({ kind }: { kind: 'memories' | 'projects' }) {
  const { prefs, update } = useJarvis();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const memory = kind === 'memories';
  const entries = prefs[kind];

  function add() {
    const text = name.trim();
    if (!text) return;
    const date = new Date().toISOString();
    const entry: Entry = { id: date, date, text };
    update(current => ({ ...current, [kind]: [entry, ...current[kind]] }));
    setName('');
    setEditing(false);
  }

  return <>
    <Notice icon={memory ? BookOpen : FolderOpen} text={memory ? 'Memory preview. Notes you add here stay on this device.' : 'Projects are kept on this device for the preview.'} />
    {!entries.length && !editing && <StateView icon={memory ? BookOpen : FolderOpen}
      title={memory ? 'Your memory starts here.' : 'Make space for a project.'}
      description={memory ? 'Save an idea, routine, or preference you want to keep in view.' : 'Add a project you’d like to keep in view.'} />}
    {entries.map(entry => <View key={entry.id}>
      <Row icon={memory ? BookOpen : FolderOpen} title={entry.text}
        subtitle={formatDay(new Date(entry.date), prefs.profile.language, prefs.profile.timezone)}
        trailing={<IconButton icon={Trash} label={memory ? 'Remove memory' : 'Remove project'} onPress={() => setConfirm(entry.id)} />} />
      {confirm === entry.id && <View style={styles.confirm}>
        <Copy tone="danger">Remove this {memory ? 'memory' : 'project'}?</Copy>
        <Button kind="outline" label="Remove" onPress={() => {
          update(current => ({ ...current, [kind]: current[kind].filter(item => item.id !== entry.id) }));
          setConfirm(null);
        }} />
        <Button kind="quiet" label="Cancel" onPress={() => setConfirm(null)} />
      </View>}
    </View>)}
    <View style={styles.add}>
      {editing ? <>
        <Field label={memory ? 'Memory note' : 'Project name'} placeholder={memory ? 'Something worth remembering' : 'Name your project'}
          maxLength={memory ? 240 : 80} value={name} onChangeText={setName} onSubmitEditing={add} returnKeyType="done" />
        <Button label={memory ? 'Save memory' : 'Save project'} onPress={add} disabled={!name.trim()} />
        <Button kind="quiet" label="Cancel" onPress={() => { setEditing(false); setName(''); }} />
      </> : <Button kind="outline" label={memory ? 'Add a memory' : 'Add a project'} icon={Plus} onPress={() => setEditing(true)} />}
    </View>
  </>;
}

export function Personal() {
  const router = useRouter();
  const { colors, prefs, account } = useJarvis();
  const [current, setCurrent] = useState<(typeof views)[number]>('Overview');
  const initial = Array.from(prefs.profile.name.trim())[0]?.toUpperCase() || 'J';
  const interests = account?.interests.filter(item => item.active) ?? [];
  const goals = account?.goals ?? [];
  const timeline = [
    ...prefs.memories.map(entry => ({ ...entry, kind: 'Memory added' })),
    ...prefs.projects.map(entry => ({ ...entry, kind: 'Project added' })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  return <Screen>
    <PageHeading title="Personal" description="See and manage what JARVIS knows about you."
      action={<IconButton icon={Settings2} label="Settings" onPress={() => router.push('/settings')} />} />
    <Segments values={views} current={current} onChange={setCurrent} />
    {current === 'Overview' && <>
      <View style={[styles.profile, { borderColor: colors.border }]}>
        <View style={[styles.avatar, { backgroundColor: colors.accentWash }]}><Display size={34} accent>{initial}</Display></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Label accent>YOUR PROFILE</Label>
          <Display size={36}>{prefs.profile.name}</Display>
          <Copy tone="muted" style={{ fontSize: 12 }}>{account?.profile.occupation || prefs.profile.language}</Copy>
        </View>
      </View>
      {!!account?.profile.description && <Copy tone="muted" style={{ marginTop: 10 }}>{account.profile.description}</Copy>}
      <Row icon={CircleUserRound} title="Edit profile" onPress={() => router.push('/profile-edit')} />
      <View style={styles.section}>
        <SectionHeading title="Interests" action="Manage" onPress={() => router.push('/interests')} />
        {interests.length ? <View style={styles.tags}>{interests.map(item => <Tag key={item.id}>{item.topic}</Tag>)}</View> :
          <Copy tone="muted">Add interests in your profile when you’re ready.</Copy>}
      </View>
      <View style={styles.section}>
        <SectionHeading title="Goals" action="Manage" onPress={() => router.push('/goals')} />
        {goals.length ? goals.map(goal => <Row key={goal.id} icon={Target} title={goal.title} subtitle={goal.status} />) :
          <Copy tone="muted">Add a goal in your profile when you’re ready.</Copy>}
      </View>
    </>}
    {current === 'Memory' && <EntryList key="memory" kind="memories" />}
    {current === 'Projects' && <EntryList key="project" kind="projects" />}
    {current === 'Timeline' && (timeline.length ?
      timeline.map(entry => <Row key={`${entry.kind}-${entry.id}`} icon={CalendarClock} title={entry.kind}
        subtitle={`${formatDay(new Date(entry.date), prefs.profile.language, prefs.profile.timezone)} · ${entry.text}`} />) :
      <StateView icon={CalendarClock} title="Your timeline is clear." description="Memories and projects you add will appear here."
        action="Go to Memory" onPress={() => setCurrent('Memory')} />)}
  </Screen>;
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  avatar: { width: 62, height: 62, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  section: { marginTop: space.xl },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  add: { marginTop: space.md, gap: space.md },
  confirm: { marginVertical: 10, gap: 7 },
});
