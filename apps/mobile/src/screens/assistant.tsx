import { useRouter } from 'expo-router';
import { ArrowUp, ArrowUpRight, AudioLines, Clock3, RotateCcwClock as HistoryIcon, MessageCircle, Orbit, Sparkles } from '../icons';
import { type ComponentRef, Fragment, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { demoResponse, suggestions } from '../data';
import { OrbitMark } from '../orb';
import { useJarvis } from '../state';
import { font, space } from '../theme';
import { BackButton, Button, Copy, Display, IconButton, Label, Notice, PageHeading, Row, Screen, StateView, Tag, useTactile } from '../ui';

function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/).map((part, index) =>
    part.startsWith('**') ? <Text key={index} style={{ fontFamily: font.bold }}>{part.slice(2, -2)}</Text> : <Fragment key={index}>{part}</Fragment>);
}

function MarkdownResponse() {
  const { colors } = useJarvis();
  return <View style={styles.markdown}>
    {demoResponse.split('\n\n').map((block, index) => {
      if (index === 0) return <Display key={block} size={31}>{block}</Display>;
      if (block.startsWith('- ')) return <View key={block} style={{ gap: 6 }}>
        {block.split('\n').map(line => <View key={line} style={styles.listLine}>
          <Copy tone="accent">•</Copy><Copy style={{ flex: 1 }}>{inline(line.slice(2))}</Copy>
        </View>)}
      </View>;
      if (block.startsWith('> ')) return <View key={block} style={[styles.quote, { borderColor: colors.accent }]}><Copy tone="muted" style={{ fontSize: 12 }}>{block.slice(2)}</Copy></View>;
      return <Copy key={block}>{inline(block)}</Copy>;
    })}
  </View>;
}

export function Assistant() {
  const router = useRouter();
  const { colors, conversations, startConversation, reducedMotion } = useJarvis();
  const [prompt, setPrompt] = useState('');
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const tactile = useTactile();
  const pending = conversations.some(item => !item.response);
  const canSend = !!prompt.trim() && !pending;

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
      <IconButton icon={ArrowUp} label="Send message" filled disabled={!canSend} onPress={send} />
    </View>
    <Copy tone="muted" style={styles.composerNote}>Demo replies are examples. Messages stay in this session.</Copy>
  </View>;

  return <Screen footer={composer} followContent={conversations.length > 0}>
    <PageHeading title="Assistant" description="A space to think things through."
      action={<View style={styles.headerActions}>
        <IconButton icon={HistoryIcon} label="Conversation history" onPress={() => router.push('/history')} />
        <IconButton icon={AudioLines} label="Open Voice Mode" onPress={() => router.push('/voice')} />
      </View>} />
    <View style={styles.context}>
      <Tag>Demo conversation</Tag>
      <View style={styles.contextHint}>
        <Orbit size={14} color={colors.accent} />
        <Copy tone="muted" style={{ fontSize: 12 }}>Sample briefing context</Copy>
      </View>
    </View>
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
          <OrbitMark size={21} /><Label accent>JARVIS · DEMO</Label>
        </View>
        {item.response ? <MarkdownResponse /> : <View accessibilityLiveRegion="polite" style={styles.thinking}>
          {!reducedMotion && <ActivityIndicator size="small" color={colors.accent} />}
          <Copy tone="muted">Preparing a sample reply…</Copy>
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
    <PageHeading title="Conversations" back={<BackButton fallback="/assistant" />} description="Messages from this preview session." />
    {!conversations.length ? <StateView icon={MessageCircle} title="A fresh conversation." description="Prompts you send in this session appear here."
      action="Go to Assistant" onPress={() => router.replace('/assistant')} /> : <>
      <Notice icon={Clock3} text="History clears when this app session ends." />
      {[...conversations].reverse().map(item => <Row key={item.id} title={item.prompt} icon={Sparkles}
        subtitle={new Date(item.date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} onPress={() => router.replace('/assistant')} />)}
      <View style={{ marginTop: 18, gap: 8 }}>
        {confirm && <Notice text="Clear every message in this preview session?" />}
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
  markdown: { gap: 12 },
  listLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  quote: { borderLeftWidth: 2, paddingLeft: 11 },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
