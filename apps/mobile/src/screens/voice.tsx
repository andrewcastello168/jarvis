import { useRouter } from 'expo-router';
import { Captions, CircleAlert, Mic, Square, Volume2, VolumeX, X } from '../icons';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Orb } from '../orb';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Display, IconButton, Label, Notice, Screen } from '../ui';

type Stage = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error';

const stages: Record<Stage, { title: string; detail: string }> = {
  idle: { title: 'Ready when you are.', detail: 'Tap the microphone to see a scripted voice interaction.' },
  listening: { title: 'Listening', detail: 'Previewing how the orb reacts to a voice.' },
  transcribing: { title: 'Transcribing', detail: 'Previewing the transition from voice to text.' },
  thinking: { title: 'Thinking', detail: 'Previewing how JARVIS signals a pause.' },
  speaking: { title: 'Speaking', detail: 'Previewing how a reply appears.' },
  error: { title: 'Voice unavailable', detail: 'This is an example of a session interruption.' },
};

const nextStage: Partial<Record<Stage, { next: Stage; duration: number }>> = {
  listening: { next: 'transcribing', duration: 2600 },
  transcribing: { next: 'thinking', duration: 1750 },
  thinking: { next: 'speaking', duration: 2000 },
  speaking: { next: 'idle', duration: 3200 },
};

const wave = [4, 7, 11, 17, 9, 22, 29, 19, 37, 25, 42, 27, 32, 16, 21, 14, 10, 6, 4];

function Waveform({ active }: { active: boolean }) {
  const { colors, reducedMotion } = useJarvis();
  const motion = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active || reducedMotion) {
      motion.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(motion, { toValue: 1, duration: 530, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
      Animated.timing(motion, { toValue: 0, duration: 530, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [active, motion, reducedMotion]);

  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.wave}>
    {wave.map((size, index) => <Animated.View key={index} style={{
      width: 3, height: active ? size : Math.max(3, size * 0.27), borderRadius: 2,
      backgroundColor: active ? colors.accent : colors.faint, opacity: active ? 0.9 : 0.45,
      transform: [{ scaleY: motion.interpolate({ inputRange: [0, 1], outputRange: index % 2 ? [0.59, 1] : [1, 0.57] }) }],
    }} />)}
  </View>;
}

export function Voice() {
  const router = useRouter();
  const { colors, prefs, savePreferences } = useJarvis();
  const action = useAction();
  const { width, height } = useWindowDimensions();
  const [stage, setStage] = useState<Stage>('idle');
  const [muted, setMuted] = useState(false);
  const [didShowWords, setDidShowWords] = useState(false);
  const activity = stage !== 'idle' && stage !== 'error';
  const moving = (stage === 'listening' || stage === 'speaking') && !muted;
  const size = Math.min(280, width * 0.69, height * 0.43);

  useEffect(() => {
    const transition = nextStage[stage];
    if (!transition) return;
    const timer = setTimeout(() => {
      setStage(transition.next);
      if (transition.next === 'speaking') setDidShowWords(true);
    }, transition.duration);
    return () => clearTimeout(timer);
  }, [stage]);

  function end() {
    if (router.canGoBack()) router.back();
    else router.replace('/assistant');
  }

  return <Screen full>
    <View style={styles.voiceTop}>
      <BackButton fallback="/assistant" />
      <Label accent>VOICE PREVIEW</Label>
      <IconButton icon={Captions} label={prefs.transcripts ? 'Hide transcript' : 'Show transcript'} selected={prefs.transcripts} disabled={action.busy}
        onPress={() => action.run(() => savePreferences({ voice: { transcript: !prefs.transcripts } }))} />
    </View>
    {!!action.error && <Notice danger text={action.error} />}
    <View style={styles.hero}>
      <View style={[styles.orbFrame, { width: size + 20, height: size + 20, backgroundColor: '#19251D', borderColor: '#425545' }]}>
        <Orb size={size} active={moving} />
      </View>
      <Waveform active={moving} />
      <View accessibilityLiveRegion="polite" style={styles.state}>
        <Display size={44} style={{ textAlign: 'center' }}>{stages[stage].title}</Display>
        <Copy tone="muted" style={styles.caption}>{stages[stage].detail}</Copy>
      </View>
    </View>
    <View style={styles.controls}>
      <IconButton icon={muted ? VolumeX : Volume2} label={muted ? 'Unmute waveform' : 'Mute waveform'} selected={muted} onPress={() => setMuted(value => !value)} />
      <IconButton icon={activity ? Square : Mic} label={activity ? 'Stop voice preview' : 'Start voice preview'} filled
        onPress={() => { setStage(activity ? 'idle' : 'listening'); if (!activity) setDidShowWords(false); }} />
      <IconButton icon={X} label="End voice session" onPress={end} />
    </View>
    <Copy tone="faint" style={styles.caption}>Scripted demo · Microphone access is off</Copy>
    {stage === 'error' ? <View style={styles.scenario}>
      <Notice icon={CircleAlert} text="In a live session, try again after checking your connection and microphone access." danger />
      <Button kind="outline" label="Reset preview" onPress={() => { setStage('idle'); setDidShowWords(false); }} />
    </View> : <View style={styles.scenario}><Button kind="quiet" label="Try error state" icon={CircleAlert} onPress={() => setStage('error')} /></View>}
    {prefs.transcripts && <View style={[styles.transcript, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Label accent>EXAMPLE TRANSCRIPT</Label>
      <Copy tone="muted">{didShowWords ? 'You: What’s in today’s briefing?\nJARVIS: Start with one discovery and a moment to focus.' : 'Sample dialogue appears here when the demo reaches its reply.'}</Copy>
    </View>}
  </Screen>;
}

const styles = StyleSheet.create({
  voiceTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hero: { alignItems: 'center', marginTop: 32, marginBottom: 26, gap: 15 },
  orbFrame: { alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderWidth: 1 },
  wave: { flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center', height: 48 },
  state: { alignItems: 'center', gap: 8 },
  caption: { textAlign: 'center', alignSelf: 'center', maxWidth: 290, marginTop: 4, fontSize: 13, lineHeight: 19 },
  controls: { flexDirection: 'row', gap: 18, justifyContent: 'center', marginBottom: 10 },
  scenario: { marginTop: 12 },
  transcript: { marginTop: 13, borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
});
