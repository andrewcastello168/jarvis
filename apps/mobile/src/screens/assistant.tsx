import { useRouter } from 'expo-router';
import { ArrowUp, ArrowUpRight, AudioLines, RotateCcwClock as HistoryIcon, Orbit, Plus, Square } from '../icons';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { useConversation } from '../assistant-session';
import { assistantPrompts } from '../personalization';
import type { Watchlist } from './radar-personal';
import { OrbitMark } from '../orb';
import { useJarvis } from '../state';
import { font, space } from '../theme';
import { useAiResource } from './ai';
import { PluginCard } from './plugin-activity';
import { MarkdownResponse } from './markdown';
import { Button, Copy, Display, IconButton, Label, LoadingView, Notice, PageHeading, Screen, Tag, useTactile } from '../ui';

export function Assistant() {
  const router = useRouter();
  const { colors, reducedMotion, online, ai, account, client } = useJarvis();
  const chat = useConversation();
  const { width, fontScale } = useWindowDimensions();
  const compactHeader = width < 375 || fontScale > 1.1;
  const conversations = chat.turns;
  const memory = chat.chat?.memory;
  const [prompt, setPrompt] = useState('');
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const tactile = useTactile();
  const metadata = useAiResource(ai.config);
  const personalization = account?.preferences.privacy.personalization === true;
  const watchlist = useAiResource(useCallback(() => personalization
    ? client.request<Watchlist[]>('/radar/watchlists') : Promise.resolve([]), [client, personalization]));
  const followed = watchlist.data?.filter(item => item.enabled && item.topic) ?? [];
  const suggestedTopic = followed.find(item => item.hasMappedSources) ?? followed.find(item => item.knownTopic) ?? followed[0];
  const suggestions = assistantPrompts(account, suggestedTopic?.topic);
  const pending = chat.generating;
  const canSend = !!prompt.trim() && !pending && online && (metadata.data?.available === true || metadata.data?.localPlugins === true) && !chat.chat?.archivedAt && !chat.loading && (!chat.id || !!chat.chat);

  function send() {
    if (!canSend) return;
    void chat.send(prompt.trim());
    setPrompt('');
    Keyboard.dismiss();
  }

  const composer = <View style={styles.composer}>
    <View style={[styles.composerBox, { backgroundColor: colors.surface, borderColor: focused ? colors.accent : colors.border }]}>
      <TextInput ref={input} style={[styles.composerInput, { color: colors.ink }]}
        accessibilityLabel="Message JARVIS" placeholder="Ask JARVIS anything…" placeholderTextColor={colors.faint}
        multiline maxLength={600} value={prompt} onChangeText={setPrompt} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
      {pending ? <IconButton icon={Square} label="Stop generation" filled onPress={chat.stop} disabled={!chat.busy} /> :
        <IconButton icon={ArrowUp} label="Send message" filled disabled={!canSend} onPress={send} />}
    </View>
    <Copy tone="muted" style={styles.composerNote}>{chat.chat?.archivedAt ? 'Archived conversation' : 'Saved to your JARVIS account'}</Copy>
  </View>;

  const headerActions = <View style={[styles.headerActions, compactHeader && styles.compactActions]}>
    <IconButton icon={Plus} label="Start new conversation" disabled={!chat.id || chat.busy}
      onPress={() => { router.replace('/assistant'); setPrompt(''); }} />
    <IconButton icon={HistoryIcon} label="Conversation history" onPress={() => router.push('/history')} />
    <IconButton icon={AudioLines} label="Open Voice Mode" onPress={() =>
      router.push(chat.chat?.channel === 'voice' ? { pathname: '/voice', params: { conversationId: chat.chat.id } } : '/voice')} />
  </View>;
  return <Screen footer={composer} followContent={conversations.length > 0}>
    <PageHeading title="Assistant" description={chat.chat?.title ?? "A space to think things through."}
      action={compactHeader ? undefined : headerActions} />
    {compactHeader && headerActions}
    <View style={styles.context}>
      <Tag>{metadata.data?.mode === 'mock' ? 'Local simulation' : 'Saved chat'}</Tag>
      <View style={styles.contextHint}>
        <Orbit size={14} color={colors.accent} />
        <Copy tone="muted" style={{ fontSize: 12 }}>{account?.preferences.privacy.personalization === false ? 'Current message only' : 'Personal context allowed'}</Copy>
      </View>
    </View>
    {chat.sources.length > 0 && <Copy tone="muted" style={{ marginTop: 10, fontSize: 12 }}>
      Used context from {chat.sources.map(source => source === 'radar' ? 'Radar' : source).join(', ')}.
    </Copy>}
    {!!(memory?.active || memory?.suggested) && <View style={styles.serviceNote}>
      <Copy tone="muted" style={{ fontSize: 12 }}>{memory?.suggested
        ? 'JARVIS has a memory suggestion from this chat.' : 'This chat contributed to your memory.'}</Copy>
      <Button kind="quiet" label={memory?.suggested ? 'Review memory suggestions' : 'View personal memory'}
        onPress={() => router.push({ pathname: '/personal', params: { section: 'Memory' } })} />
    </View>}
    {chat.error && <View style={styles.serviceNote}>
      <Notice danger text={chat.error} />
      <Button label="Reload conversation" kind="outline" onPress={chat.refresh} />
    </View>}
    {chat.loading && <LoadingView />}
    {chat.chat?.archivedAt && <Notice text="Restore this conversation from History to reply." />}
    {chat.hasOlder && <Button kind="quiet" label="Load earlier messages" onPress={() => void chat.loadOlder()} />}
    {(metadata.error || metadata.data?.available === false) && <View style={styles.serviceNote}>
      <Notice danger text={metadata.error || (metadata.data?.localPlugins ? 'The AI provider is unavailable. Connected mock tools can still run locally.' : 'The AI provider is unavailable.')} />
      <Button kind="outline" label="Check provider again" onPress={metadata.retry} />
    </View>}
    {metadata.data?.mode === 'inferhub' && <View style={styles.serviceNote}>
      <Copy tone="muted" style={{ fontSize: 12 }}>InferHub and its upstream services process messages and any permitted context used by Assistant.</Copy>
    </View>}
    {!chat.loading && !chat.error && conversations.length === 0 ? <View style={styles.empty}>
      <View style={[styles.emptyMark, { backgroundColor: colors.accentWash, borderColor: colors.border }]}><OrbitMark size={43} /></View>
      <Display size={39}>What’s on your mind?</Display>
      <Copy tone="muted">Start with a question or try one of these prompts.</Copy>
      <View style={styles.suggestions}>
        {suggestions.map(label => <Pressable key={label} accessibilityRole="button" onPress={() => { tactile(); setPrompt(label); input.current?.focus(); }}
          style={({ pressed }) => [styles.suggestion, { borderColor: colors.border, backgroundColor: pressed ? colors.raised : colors.surface }]}>
          <Copy weight="semibold" style={{ flex: 1 }}>{label}</Copy>
          <ArrowUpRight size={16} color={colors.accent} strokeWidth={1.7} />
        </Pressable>)}
      </View>
    </View> : <View style={styles.thread}>
      {conversations.map(item => <View key={item.id} style={styles.turn}>
        <View style={[styles.userMessage, { backgroundColor: colors.accentWash }]}><Copy>{item.prompt}</Copy></View>
        <View style={styles.fromAssistant}>
          <OrbitMark size={21} /><Label accent>{metadata.data?.mode === 'mock' ? 'JARVIS · LOCAL SIMULATION' : 'JARVIS'}</Label>
        </View>
        {!!item.response && (!item.activity || item.activity.state === 'denied') && <MarkdownResponse text={item.response} />}
        {!!item.activity && <PluginCard entry={item.activity} />}
        {item.status === 'generating' && !item.response && <View accessibilityLiveRegion="polite" style={styles.thinking}>
          {!reducedMotion && <ActivityIndicator size="small" color={colors.accent} />}
          <Copy tone="muted">Thinking…</Copy>
        </View>}
        {item.status === 'generating' && !!item.response && <Copy accessibilityLiveRegion="polite" tone="muted">Responding…</Copy>}
        {item.status === 'cancelled' && <>
          <Copy accessibilityLiveRegion="polite" tone="muted">Generation stopped.</Copy>
          {!chat.chat?.archivedAt && item.id === conversations.at(-1)?.id && <Button label="Retry stopped response" kind="quiet"
            disabled={pending || !online} onPress={() => void chat.send(item.prompt, item)} />}
        </>}
        {item.error && item.status !== 'cancelled' && <View style={styles.serviceNote}>
          <Notice danger text={item.error.message} />
          {item.error.code === 'AI_BUDGET_EXCEEDED' && <Button kind="outline" label="View AI usage" onPress={() => router.push('/ai-usage')} />}
          {item.error.code === 'INPUT_LIMIT' && <Button kind="outline" label="Start a new chat" disabled={pending} onPress={() => router.replace('/assistant')} />}
          {item.error.retryable && !chat.chat?.archivedAt && item.id === conversations.at(-1)?.id && <>
            <Copy tone="muted" style={{ fontSize: 12 }}>Retry starts a new request. Usage from an interrupted request may still count.</Copy>
            <Button kind="outline" label="Retry message" disabled={pending || !online || metadata.data?.available === false}
              onPress={() => void chat.send(item.prompt, item)} />
          </>}
        </View>}
      </View>)}
    </View>}
  </Screen>;
}

const styles = StyleSheet.create({
  headerActions: { flexDirection: 'row', gap: 7 },
  compactActions: { marginTop: -8, marginBottom: 8 },
  context: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  contextHint: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  empty: { alignItems: 'flex-start', gap: 12, marginTop: 36 },
  emptyMark: { width: 70, height: 70, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, marginBottom: 2 },
  suggestions: { width: '100%', gap: 7, marginTop: 9 },
  suggestion: { minHeight: 47, borderWidth: 1, borderRadius: 13, paddingHorizontal: 13, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  composer: { gap: 4 },
  composerBox: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderWidth: 1, borderRadius: 17, padding: 5 },
  composerInput: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 108, paddingVertical: 11, paddingHorizontal: 10, fontFamily: font.medium, fontSize: 16 },
  composerNote: { alignSelf: 'center', textAlign: 'center', fontSize: 10, lineHeight: 16 },
  thread: { gap: space.xl, marginTop: space.xl },
  turn: { gap: 12 },
  userMessage: { alignSelf: 'flex-end', maxWidth: '88%', borderRadius: 16, paddingHorizontal: 13, paddingVertical: 9 },
  fromAssistant: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  serviceNote: { gap: 8, marginTop: 9 },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
