import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import type { Conversation, Page } from '../brain';
import { Archive, MessageCircle, Plus } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Field, LoadingView, Notice, PageHeading, Row, Screen, Segments, StateView } from '../ui';
import { useAiResource } from './ai';

export function History() {
  const router = useRouter();
  const { client } = useJarvis();
  const action = useAction();
  const [view, setView] = useState<'Recent' | 'Archived'>('Recent');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<{ id: string; title: string }>();
  const [confirm, setConfirm] = useState<string>();
  const load = useCallback(() => client.request<Page<Conversation> & { expired: number }>(`/conversations?archived=${view === 'Archived'}&q=${encodeURIComponent(query)}&offset=${offset}`), [client, query, view, offset]);
  const list = useAiResource(load);
  const open = (id: string) => router.dismissTo({ pathname: '/assistant', params: { conversationId: id } });
  const mutate = (task: () => Promise<unknown>) => action.run(async () => {
    await task();
    setConfirm(undefined);
    setExpanded(undefined);
    list.retry();
  });

  return <Screen full>
    <PageHeading title="Conversations" back={<BackButton fallback="/assistant" />} description="Pick up where you left off." />
    <View style={{ gap: space.md }}>
      <Button label="New conversation" icon={Plus} disabled={action.busy} onPress={() => action.run(async () => {
        const chat = await client.request<Conversation>('/conversations', { method: 'POST', body: {} });
        open(chat.id);
      })} />
      <Segments values={['Recent', 'Archived']} current={view} onChange={value => { setOffset(0); setView(value); }} />
      <Field label="Search conversations" value={query} onChangeText={value => { setOffset(0); setQuery(value); }} maxLength={100} />
      {!!action.error && <Notice danger text={action.error} />}
      {list.error && <><Notice danger text={list.error} /><Button label="Retry loading history" kind="outline" onPress={list.retry} /></>}
      {!list.data && !list.error && <LoadingView />}
      {list.data?.items.length === 0 && <StateView icon={MessageCircle} title="No conversations here."
        description={query ? 'Try another title.' : view === 'Archived' ? 'Archived conversations will appear here.' : 'Start a conversation when you’re ready.'} />}
      {list.data?.items.map(chat => <View key={chat.id}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Row icon={chat.archivedAt ? Archive : MessageCircle} title={chat.title} subtitle={new Date(chat.updatedAt).toLocaleDateString()}
              onPress={() => open(chat.id)} />
          </View>
          <Button label="Manage" kind="quiet" onPress={() =>
            setExpanded(current => current?.id === chat.id ? undefined : { id: chat.id, title: chat.title })} />
        </View>
        {expanded?.id === chat.id && <View style={{ gap: space.sm }}>
          <Field label="Conversation title" value={expanded.title} onChangeText={title => setExpanded({ id: chat.id, title })} maxLength={120} />
          <Button label="Save title" kind="outline" disabled={!expanded.title.trim() || action.busy} onPress={() => mutate(() =>
            client.request(`/conversations/${chat.id}`, { method: 'PATCH', body: { title: expanded.title } }))} />
          <Button label={chat.archivedAt ? 'Restore conversation' : 'Archive conversation'} kind="quiet" disabled={action.busy}
            onPress={() => mutate(() => client.request(`/conversations/${chat.id}`, { method: 'PATCH', body: { archived: !chat.archivedAt } }))} />
          {confirm === chat.id && <Notice danger text="This permanently deletes the transcript. Confirmed memories remain in Personal." />}
          <Button label={confirm === chat.id ? 'Confirm conversation deletion' : 'Delete conversation'} kind="outline" disabled={action.busy}
            onPress={() => confirm === chat.id ? mutate(() => client.request(`/conversations/${chat.id}`, { method: 'DELETE' })) : setConfirm(chat.id)} />
        </View>}
      </View>)}
      {list.data?.hasMore && <Button label="Next conversations" kind="quiet" onPress={() => setOffset(value => value + 40)} />}
      {offset > 0 && <Button label="Previous conversations" kind="quiet" onPress={() => setOffset(value => Math.max(0, value - 40))} />}
      {!!list.data?.expired && <>
        <Copy tone="muted">{list.data.expired} outside your retention window.</Copy>
        {confirm === 'expired' && <Notice danger text="Permanently delete these expired conversations and their transcripts?" />}
        <Button label={confirm === 'expired' ? 'Confirm expired conversation deletion' : 'Delete expired conversations'} kind="outline" disabled={action.busy}
          onPress={() => confirm === 'expired' ? mutate(() => client.request('/conversations/expired', { method: 'DELETE' })) : setConfirm('expired')} />
      </>}
    </View>
  </Screen>;
}
