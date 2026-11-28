import { useRouter } from 'expo-router';
import { ArrowUp, ArrowUpRight, AudioLines, Clock3, RotateCcwClock as HistoryIcon, MessageCircle, Orbit, Sparkles, Square } from '../icons';
import { type ComponentRef, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { suggestions } from '../data';
import { OrbitMark } from '../orb';
import { useJarvis } from '../state';
import { font, space } from '../theme';
import { useAiResource } from './ai';
import { MarkdownResponse } from './markdown';
import { BackButton, Button, Copy, Display, IconButton, Label, Notice, PageHeading, Row, Screen, StateView, Tag, useTactile } from '../ui';

export function Assistant() {
  const router = useRouter();
  const { colors, conversations, startConversation, stopConversation, reducedMotion, online, ai, account } = useJarvis();
  const [prompt, setPrompt] = useState('');
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const tactile = useTactile();
  const metadata = useAiResource(ai.config);
  const pending = conversations.some(item => item.status === 'thinking' || item.status === 'responding');
  const canSend = !!prompt.trim() && !pending && online && metadata.data?.available === true;

  function send() {
    if (!canSend) return;
    startConversation(prompt.trim());
    setPrompt('');
    Keyboard.dismiss();
  }

  const composer = <View style={styles.composer}>
    <View style={[styles.composerBox, { backgroundColor: colors.surface, borderColor: focused ? colors.accent : colors.border }]}>
      <TextInput ref={input} style={[styles.composerInput, { color: colors.ink }]}
        accessibilityLabel="Message JARVIS" placeholder="Ask JARVIS anything…" placeholderTextColor={colors.faint}
        multiline maxLength={600} value={prompt} onChangeText={setPrompt} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
      {pending ? <IconButton icon={Square} label="Stop generation" filled onPress={stopConversation} /> :
        <IconButton icon={ArrowUp} label="Send message" filled disabled={!canSend} onPress={send} />}
    </View>
    <Copy tone="muted" style={styles.composerNote}>Chat history clears when this app session ends.</Copy>
  </View>;

  return <Screen footer={composer} followContent={conversations.length > 0}>
    <PageHeading title="Assistant" description="A space to think things through."
      action={<View style={styles.headerActions}>
        <IconButton icon={HistoryIcon} label="Conversation history" onPress={() => router.push('/history')} />
        <IconButton icon={AudioLines} label="Open Voice Mode" onPress={() => router.push('/voice')} />
      </View>} />
    <View style={styles.context}>
      <Tag>{metadata.data?.mode === 'mock' ? 'Local simulation' : 'Temporary chat'}</Tag>
      <View style={styles.contextHint}>
        <Orbit size={14} color={colors.accent} />
        <Copy tone="muted" style={{ fontSize: 12 }}>{account?.preferences.privacy.personalization === false ? 'Current message only' : 'Recent chat context'}</Copy>
      </View>
    </View>
    {(metadata.error || metadata.data?.available === false) && <View style={styles.serviceNote}>
      <Notice danger text={metadata.error || 'The AI provider is unavailable.'} />
      <Button kind="outline" label="Check provider again" onPress={metadata.retry} />
    </View>}
    {metadata.data?.mode === 'inferhub' && <View style={styles.serviceNote}>
      <Copy tone="muted" style={{ fontSize: 12 }}>InferHub and its upstream services process messages sent to Assistant.</Copy>
    </View>}
    {conversations.length === 0 ? <View style={styles.empty}>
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
        {!!item.response && <MarkdownResponse text={item.response} />}
        {item.status === 'thinking' && <View accessibilityLiveRegion="polite" style={styles.thinking}>
          {!reducedMotion && <ActivityIndicator size="small" color={colors.accent} />}
          <Copy tone="muted">Thinking…</Copy>
        </View>}
        {item.status === 'responding' && <Copy accessibilityLiveRegion="polite" tone="muted">Responding…</Copy>}
        {item.status === 'stopped' && <Copy accessibilityLiveRegion="polite" tone="muted">Generation stopped.</Copy>}
        {item.error && <View style={styles.serviceNote}>
          <Notice danger text={item.error.message} />
          {item.error.code === 'AI_BUDGET_EXCEEDED' && <Button kind="outline" label="View AI usage" onPress={() => router.push('/ai-usage')} />}
          {item.error.code === 'INPUT_LIMIT' && <Button kind="outline" label="Clear conversation" disabled={pending} onPress={() => router.push('/history')} />}
          {item.error.retryable && <>
            <Copy tone="muted" style={{ fontSize: 12 }}>Retry starts a new request. Usage from an interrupted request may still count.</Copy>
            <Button kind="outline" label="Retry message" disabled={pending || !online || metadata.data?.available === false}
              onPress={() => startConversation(item.prompt, item.id)} />
          </>}
        </View>}
      </View>)}
    </View>}
  </Screen>;
}

export function History() {
  const { conversations, clearConversations } = useJarvis();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  return <Screen full>
    <PageHeading title="Conversations" back={<BackButton fallback="/assistant" />} description="Messages from this app session." />
    {!conversations.length ? <StateView icon={MessageCircle} title="A fresh conversation." description="Prompts you send in this session appear here."
      action="Go to Assistant" onPress={() => router.replace('/assistant')} /> : <>
      <Notice icon={Clock3} text="History clears when this app session ends." />
      {[...conversations].reverse().map(item => <Row key={item.id} title={item.prompt} icon={Sparkles}
        subtitle={new Date(item.date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} onPress={() => router.replace('/assistant')} />)}
      <View style={{ marginTop: 18, gap: 8 }}>
        {confirm && <Notice text="Clear every message in this session?" />}
        <Button kind="outline" label={confirm ? 'Confirm clear' : 'Clear session history'} onPress={() => {
          if (confirm) { clearConversations(); setConfirm(false); }
          else setConfirm(true);
        }} />
        {confirm && <Button kind="quiet" label="Cancel" onPress={() => setConfirm(false)} />}
      </View>
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  headerActions: { flexDirection: 'row', gap: 7 },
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
