import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Page } from '../brain';
import { Archive, BookOpen, CalendarClock, FolderOpen, Plus } from '../icons';
import { formatDay } from '../data';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, Field, Label, LoadingView, Notice, Option, Row, SectionHeading, Segments, StateView, Tag } from '../ui';
import { useAiResource } from './ai';

const kinds = {
  fact: 'Fact', preference: 'Preference', interest: 'Interest', goal: 'Goal',
  skill: 'Skill', work: 'Work', project: 'Project note', decision: 'Decision',
} as const;
type Kind = keyof typeof kinds;
const kindLabels = Object.keys(kinds) as Kind[];
type Memory = {
  id: string; content: string; updatedAt: string; kind: Kind; status: 'active' | 'candidate' | 'archived'; origin: 'manual' | 'automatic';
  proposedAction?: 'CREATE' | 'UPDATE' | 'MERGE' | 'ARCHIVE'; expiresAt?: string;
};
type MemoryDetail = Memory & { provenance: { conversationId: string; title: string; message: string; date: string }[];
  revisions: { id: string; content: string; revision: number }[] };
type ProjectStatus = 'active' | 'paused' | 'completed' | 'archived';
type Project = { id: string; title: string; summary: string; status: ProjectStatus; targetDate: string | null; updatedAt: string };
const statuses: ProjectStatus[] = ['active', 'paused', 'completed', 'archived'];
const sections = { Confirmed: 'active', 'To review': 'candidate', Archived: 'archived' } as const;
type MemorySection = keyof typeof sections;

export function Memories({ onClear }: { onClear?: () => void }) {
  const { client, account } = useJarvis();
  const router = useRouter();
  const action = useAction();
  const privacy = account?.preferences.privacy;
  const recall = privacy?.personalization !== false && privacy?.personalMemory !== false;
  const [view, setView] = useState<MemorySection>('Confirmed');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind>();
  const [categories, setCategories] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [editor, setEditor] = useState<{ id?: string; kind: Kind; content: string }>();
  const [confirm, setConfirm] = useState(false);
  const list = useAiResource(useCallback(() => client.request<Page<Memory> & { pending: number }>(
    `/memories?status=${sections[view]}&q=${encodeURIComponent(query)}&offset=${offset}${kind ? `&kind=${kind}` : ''}`,
  ), [client, view, query, offset, kind]));
  const details = useAiResource(useCallback(() => selected ? client.request<MemoryDetail>(`/memories/${selected}`) : Promise.resolve(null), [client, selected]));
  const record = details.data?.id === selected ? details.data : null;

  function mutate(task: () => Promise<unknown>) {
    action.run(async () => {
      await task();
      setEditor(undefined);
      setSelected(undefined);
      setConfirm(false);
      list.retry();
    });
  }

  function choose(section: MemorySection) {
    setView(section);
    setOffset(0);
    setSelected(undefined);
    setConfirm(false);
  }

  return <View style={styles.stack}>
    <SectionHeading title="Personal memory" action="Privacy" onPress={() => router.push('/preference/privacy')} />
    <Copy tone="muted">{!recall
      ? 'Recall is paused. Your saved notes stay here until you turn it back on in Privacy.'
      : privacy?.automaticMemory
        ? 'JARVIS can use confirmed notes across chats and suggest new ones from eligible messages.'
        : 'JARVIS can use confirmed notes across chats. Automatic suggestions are off.'}</Copy>
    {!!list.data?.pending && <Button kind="quiet" label={`Review ${list.data.pending} pending ${list.data.pending === 1 ? 'memory' : 'memories'}`}
      onPress={() => choose('To review')} />}
    <Segments values={['Confirmed', 'To review', 'Archived']} current={view} onChange={choose} />
    <Field label="Search memories" value={query} onChangeText={value => { setOffset(0); setQuery(value); }} maxLength={100} />
    <Button kind="quiet" label={kind ? `Category · ${kinds[kind]}` : 'All categories'} onPress={() => setCategories(value => !value)} />
    {categories && <View style={styles.stack}>
      <Option label="All categories" selected={!kind} onPress={() => { setKind(undefined); setOffset(0); setCategories(false); }} />
      {kindLabels.map(value => <Option key={value} label={kinds[value]} selected={kind === value}
        onPress={() => { setKind(value); setOffset(0); setCategories(false); }} />)}
    </View>}
    {list.error && <><Notice danger text={list.error} /><Button label="Retry loading memories" kind="outline" onPress={list.retry} /></>}
    {!!action.error && <Notice danger text={action.error} />}
    {!list.data && !list.error && <LoadingView />}
    {list.data?.items.length === 0 && !editor && <StateView icon={BookOpen}
      title={query || kind ? 'No matching notes' : view === 'Confirmed' ? 'No saved notes yet' : view === 'To review' ? 'Nothing to review' : 'No archived notes'}
      description={query || kind ? 'Try a different search or category.' : view === 'To review'
        ? 'You can manage chat suggestions in Privacy.' : view === 'Archived' ? 'Notes you archive will appear here.'
        : 'Profile interests and Radar follows are saved separately. Add a note for details like a hobby or a preference.'} />}
    {list.data?.items.map(item => <View key={item.id}>
      <Row icon={item.status === 'archived' ? Archive : BookOpen} title={item.content} subtitle={kinds[item.kind]}
        onPress={() => { setSelected(selected === item.id ? undefined : item.id); setConfirm(false); }} />
      {selected === item.id && <View style={styles.detail}>
        {details.error && <><Notice danger text={details.error} /><Button label="Retry loading memory" kind="quiet" onPress={details.retry} /></>}
        {!record && !details.error && <LoadingView />}
        {record && <>
          <Tag>{record.origin === 'automatic' ? 'From conversation' : 'Confirmed by you'}</Tag>
          {!!record.expiresAt && <Copy tone="muted">Context expiry {new Date(record.expiresAt).toLocaleDateString()}</Copy>}
          <Label>Source</Label>
          {record.provenance.length ? record.provenance.map(source => <View key={`${source.conversationId}-${source.date}`}>
            <Copy selectable>{source.message}</Copy>
            <Button label={`Open ${source.title}`} kind="quiet" onPress={() =>
              router.push({ pathname: '/assistant', params: { conversationId: source.conversationId } })} />
          </View>) : <Copy tone="muted">No conversation source is available.</Copy>}
          {!!record.revisions.length && <View style={styles.stack}>
            <Label>Previous versions</Label>
            {record.revisions.map(version => <Copy key={version.id} tone="muted">{version.content}</Copy>)}
          </View>}
          {item.status === 'candidate' && <Button label={item.proposedAction === 'ARCHIVE' ? 'Approve archive' : 'Confirm memory'} disabled={action.busy}
            onPress={() => mutate(() => client.request(`/memories/${item.id}`, { method: 'PATCH', body: { action: 'confirm' } }))} />}
          {item.status !== 'candidate' && <Button label="Edit memory" kind="quiet" disabled={action.busy}
            onPress={() => setEditor({ id: item.id, kind: item.kind, content: item.content })} />}
          <Button label={item.status === 'archived' ? 'Restore memory' : 'Archive memory'} kind="quiet" disabled={action.busy}
            onPress={() => mutate(() => client.request(`/memories/${item.id}`, { method: 'PATCH',
              body: { action: item.status === 'archived' ? 'restore' : 'archive' } }))} />
          {confirm && <Notice danger text="Delete this memory and its previous versions? Original conversations stay in History." />}
          <Button label={confirm ? 'Confirm memory deletion' : 'Delete memory'} kind="outline" disabled={action.busy}
            onPress={() => confirm ? mutate(() => client.request(`/memories/${item.id}`, { method: 'DELETE' })) : setConfirm(true)} />
        </>}
      </View>}
    </View>)}
    {list.data?.hasMore && <Button label="Next memories" kind="quiet" onPress={() => setOffset(value => value + 40)} />}
    {offset > 0 && <Button label="Previous memories" kind="quiet" onPress={() => setOffset(value => Math.max(0, value - 40))} />}
    {editor ? <View style={styles.detail}>
      <SectionHeading title={editor.id ? 'Edit memory' : 'New memory'} />
      <Field label="Memory note" value={editor.content} onChangeText={content => setEditor({ ...editor, content })} maxLength={500} multiline />
      <Label>Category</Label>
      <View style={styles.options}>{kindLabels.map(value => <Option key={value} label={kinds[value]} selected={editor.kind === value}
        onPress={() => setEditor({ ...editor, kind: value })} />)}</View>
      <Button label="Save memory" disabled={action.busy || !editor.content.trim()} onPress={() => mutate(async () => {
        await client.request(editor.id ? `/memories/${editor.id}` : '/memories', {
          method: editor.id ? 'PATCH' : 'POST',
          body: { kind: editor.kind, content: editor.content },
        });
        if (!editor.id) {
          setQuery('');
          setKind(undefined);
          setCategories(false);
          choose('Confirmed');
        }
      })} />
      <Button label="Cancel" kind="quiet" onPress={() => setEditor(undefined)} />
    </View> : <Button label="Add a memory" icon={Plus} kind="outline" onPress={() => setEditor({ content: '', kind: 'fact' })} />}
    {onClear && !editor && !list.error && !!list.data?.items.length && !query && !kind &&
      <Button label="Clear all memories" kind="danger" onPress={onClear} />}
  </View>;
}

export function Projects() {
  const { client } = useJarvis();
  const action = useAction();
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<Omit<Project, 'id' | 'updatedAt'> & { id?: string }>();
  const [confirm, setConfirm] = useState(false);
  const list = useAiResource(useCallback(() => client.request<Page<Project>>(`/projects?offset=${offset}`), [client, offset]));
  function mutate(task: () => Promise<unknown>) {
    action.run(async () => {
      await task();
      setDraft(undefined);
      setConfirm(false);
      list.retry();
    });
  }
  return <View style={styles.stack}>
    <SectionHeading title="Your projects" />
    <Copy tone="muted">Track what you’re working on. Relevant active projects can help personalize Assistant.</Copy>
    {list.error && <><Notice danger text={list.error} /><Button label="Retry loading projects" kind="quiet" onPress={list.retry} /></>}
    {!!action.error && <Notice danger text={action.error} />}
    {!list.data && !list.error && <LoadingView />}
    {list.data?.items.length === 0 && !draft && <StateView icon={FolderOpen} title="Make space for a project." description="Add something you’d like to keep in view." />}
    {list.data?.items.map(item => <Row key={item.id} icon={FolderOpen} title={item.title} subtitle={item.summary || item.status}
      onPress={() => { setDraft(item); setConfirm(false); }} />)}
    {list.data?.hasMore && <Button label="Next projects" kind="quiet" onPress={() => setOffset(value => value + 40)} />}
    {offset > 0 && <Button label="Previous projects" kind="quiet" onPress={() => setOffset(value => Math.max(0, value - 40))} />}
    {draft ? <View style={styles.detail}>
      <SectionHeading title={draft.id ? 'Edit project' : 'New project'} />
      <Field label="Project name" value={draft.title} onChangeText={title => setDraft({ ...draft, title })} maxLength={120} />
      <Field label="Project summary" value={draft.summary} onChangeText={summary => setDraft({ ...draft, summary })} maxLength={1000} multiline />
      <Field label="Target date (YYYY-MM-DD)" value={draft.targetDate ?? ''} onChangeText={targetDate => setDraft({ ...draft, targetDate })} maxLength={10} />
      <Label>Status</Label>
      <View style={styles.options}>{statuses.map(status => <Option key={status} label={status[0].toUpperCase() + status.slice(1)}
        selected={status === draft.status} onPress={() => setDraft({ ...draft, status })} />)}</View>
      <Button label="Save project" disabled={action.busy || !draft.title.trim()} onPress={() => mutate(() =>
        client.request(draft.id ? `/projects/${draft.id}` : '/projects', { method: draft.id ? 'PATCH' : 'POST',
          body: { title: draft.title, summary: draft.summary, status: draft.status, targetDate: draft.targetDate || null } }))} />
      {confirm && <Notice danger text="Permanently delete this project?" />}
      {!!draft.id && <Button label={confirm ? 'Confirm project deletion' : 'Delete project'} kind="outline" disabled={action.busy}
        onPress={() => confirm ? mutate(() => client.request(`/projects/${draft.id}`, { method: 'DELETE' })) : setConfirm(true)} />}
      <Button label="Cancel" kind="quiet" onPress={() => { setDraft(undefined); setConfirm(false); }} />
    </View> : <Button label="Add a project" icon={Plus} kind="outline" onPress={() =>
      setDraft({ title: '', summary: '', status: 'active', targetDate: null })} />}
  </View>;
}

export function CollectionTimeline() {
  const { client, prefs } = useJarvis();
  const changes = useAiResource(useCallback(async () => {
    const [memories, projects] = await Promise.all([
      client.request<Page<Memory>>('/memories'), client.request<Page<Project>>('/projects'),
    ]);
    return [
      ...memories.items.map(item => ({ id: item.id, name: item.content, date: item.updatedAt, type: 'Memory confirmed' })),
      ...projects.items.map(item => ({ id: item.id, name: item.title, date: item.updatedAt, type: 'Project updated' })),
    ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
  }, [client]));
  if (changes.error) return <View style={styles.stack}>
    <Notice danger text={changes.error} /><Button label="Retry loading timeline" kind="outline" onPress={changes.retry} />
  </View>;
  if (!changes.data) return <LoadingView />;
  if (!changes.data.length) return <StateView icon={CalendarClock} title="Your timeline is clear."
    description="Recent changes to your confirmed memories and projects will appear here." />;
  return <>{changes.data.map(item => <Row key={item.id} icon={CalendarClock} title={item.name}
    subtitle={`${item.type} · ${formatDay(new Date(item.date), prefs.profile.language, prefs.profile.timezone)}`} />)}</>;
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  detail: { gap: space.sm, paddingVertical: space.md },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
