import Svg, { Ellipse } from 'react-native-svg';
import { Animated, Easing, Platform } from 'react-native';
import { useRef, useEffect } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Captions, Mic, Play, Settings2, Square, Volume2, VolumeX, X } from '../icons';
import { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { OrbitMark } from '../orb';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Display, Field, IconButton, Label, Notice, Screen, SectionHeading } from '../ui';
import { useVoiceSession, type Stage } from '../voice/session';
import { MarkdownResponse } from './markdown';
import { PluginCard } from './plugin-activity';

const stages: Record<Stage, { title: string; detail: string }> = {
  idle: { title: 'Ready when you are.', detail: 'Tap the microphone to speak, or type a message.' },
  permission: { title: 'Microphone access', detail: 'Waiting for your device to grant permission.' },
  listening: { title: 'Listening', detail: 'Your device is listening.' },
  recognizing: { title: 'Recognizing', detail: 'Your device is finishing the transcription.' },
  reviewing: { title: 'Review your words', detail: 'Correct the transcript before sending it to Assistant.' },
  thinking: { title: 'Thinking', detail: 'Assistant is preparing your reply.' },
  preparing: { title: 'Starting playback', detail: 'Waiting for your device’s speech engine.' },
  speaking: { title: 'Speaking', detail: 'Stop playback at any time.' },
  interrupted: { title: 'Turn interrupted', detail: 'Continue when you’re ready.' },
  failed: { title: 'Voice needs attention', detail: 'Try the action again when it’s available.' },
  disconnected: { title: 'You’re offline', detail: 'Reconnect to continue your voice conversation.' },
};

const wave = [0.22, 0.38, 0.51, 0.35, 0.73, 0.63, 0.91, 0.74, 1, 0.83, 0.67, 0.77, 0.45, 0.58, 0.39, 0.25, 0.14];

function Waveform({ level }: { level?: number }) {
  const { colors, reducedMotion } = useJarvis();
  const measured = level !== undefined && Number.isFinite(level);
  const strength = measured ? Math.max(0, Math.min(1, level / 10)) : 0;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.wave}
    >
      {wave.map((weight, index) => (
        <View
          key={index}
          style={{
            width: 3,
            height: 4 + (measured ? (reducedMotion ? 7 : strength * 28) * weight : 0),
            borderRadius: 2,
            backgroundColor: measured ? colors.accent : colors.border,
          }}
        />
      ))}
    </View>
  );
}

function VoiceOrbit({ size, active }: { size: number; active: boolean }) {
  const { colors, reducedMotion } = useJarvis();
  const angle = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reducedMotion || !active) return;
    const loop = Animated.loop(
      Animated.timing(angle, {
        toValue: 1,
        duration: 5200,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      angle.setValue(0);
    };
  }, [active, reducedMotion, angle]);
  return (
    <View
      style={{ alignItems: 'center', justifyContent: 'center', width: size, height: size }}
      pointerEvents="none"
      accessibilityElementsHidden
    >
      <Animated.View
        style={{
          ...StyleSheet.absoluteFill,
          transform: [{ rotate: angle.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 240 240">
          {Array.from({ length: 42 }, (_, i) => (
            <Ellipse
              key={i}
              cx={120}
              cy={120}
              rx={109 + 4 * Math.sin(i / 4)}
              ry={86 + 6 * Math.sin(i / 4)}
              transform={'rotate(' + i * 4.28 + ' 120 120)'}
              strokeWidth={0.75}
              stroke={colors.accent}
              opacity={0.52}
              fill="none"
            />
          ))}
        </Svg>
      </Animated.View>
      <OrbitMark size={size * 0.36} />
    </View>
  );
}

export function Voice() {
  const { account } = useJarvis();
  return <VoiceScreen key={account?.user.id} />;
}

function VoiceScreen() {
  const router = useRouter();
  const { conversationId } = useLocalSearchParams<{ conversationId?: string }>();
  const { colors, prefs, savePreferences, online } = useJarvis();
  const { width, height } = useWindowDimensions();
  const action = useAction();
  const voice = useVoiceSession(typeof conversationId === 'string' ? conversationId : undefined);
  const [showHistory, setShowHistory] = useState(false);
  const stage = voice.stage;
  const resting = ['idle', 'failed', 'interrupted', 'disconnected'].includes(stage);
  const active = !resting && stage !== 'reviewing';
  const size = Math.min(238, width * 0.62, height * 0.32);
  const recording = stage === 'listening';
  const canRecord = voice.enabled && voice.restored && voice.supported && !voice.expired && online;
  const settings = () => router.push({ pathname: '/preference/[id]', params: { id: 'voice' } });

  function end() {
    voice.disconnect();
    if (router.canGoBack()) router.back();
    else router.replace('/assistant');
  }

  return (
    <Screen full>
      <View style={styles.top}>
        <BackButton fallback="/assistant" />
        <Copy weight="bold" style={{ fontSize: 18 }}>
          Voice mode
        </Copy>
        <IconButton icon={Settings2} label="Voice settings" onPress={settings} />
      </View>
      <View style={styles.hero}>
        <View
          style={[
            styles.orbFrame,
            { width: size + 20, height: size + 20, backgroundColor: colors.background, borderColor: colors.accentWash },
          ]}
        >
          <VoiceOrbit size={size} active={recording || stage === 'speaking' || stage === 'thinking'} />
        </View>
        {recording && <Waveform level={voice.level} />}
        <View accessibilityLiveRegion="polite" style={styles.status}>
          <Display size={width < 350 ? 36 : 44} style={styles.center}>
            {stages[stage].title}
          </Display>
          <Copy tone="muted" style={styles.caption}>
            {voice.message || stages[stage].detail}
          </Copy>
        </View>
        {recording && <Label accent>{String(voice.seconds).padStart(2, '0')}s / 60s</Label>}
      </View>

      <View style={styles.controls}>
        <IconButton
          icon={voice.muted ? VolumeX : Volume2}
          label={voice.muted ? 'Unmute playback' : 'Mute playback'}
          selected={voice.muted}
          onPress={voice.toggleMute}
        />
        <IconButton
          icon={active ? Square : Mic}
          label={
            recording
              ? 'Stop listening'
              : stage === 'speaking' || stage === 'preparing'
                ? 'Stop playback'
                : active
                  ? 'Cancel voice turn'
                  : 'Start listening'
          }
          filled
          disabled={!active && (!canRecord || stage === 'reviewing')}
          onPress={() => {
            if (recording) voice.endRecognition();
            else if (active) voice.stop();
            else void voice.start();
          }}
        />
        <IconButton icon={X} label="End voice session" onPress={end} />
      </View>
      <Copy tone="faint" style={styles.caption}>
        Your device handles speech. It may use a network service.
      </Copy>

      <View style={styles.flow}>
        {!!action.error && <Notice danger text={action.error} />}
        {voice.expired && (
          <Notice text="This 15-minute session has ended. Reopen Voice Mode to pick up the same conversation." />
        )}
        {!voice.supported && (
          <Notice text="Speech recognition is unavailable here. Type a message or use keyboard dictation." />
        )}
        {!voice.enabled && <Button label="Enable Voice Mode in settings" kind="outline" onPress={settings} />}
        {voice.interim && (recording || stage === 'recognizing') && (
          <Copy tone="muted" style={styles.caption}>
            {voice.interim}
          </Copy>
        )}
        {(stage === 'preparing' || stage === 'speaking') && canRecord && (
          <Button label="Interrupt and speak" kind="outline" icon={Mic} onPress={voice.start} />
        )}
        {resting && voice.enabled && (
          <Button label="Type a message" kind={voice.supported ? 'quiet' : 'outline'} onPress={voice.edit} />
        )}
        {resting && voice.activated && (
          <Button label="Pause microphone session" kind="quiet" onPress={() => voice.stop()} />
        )}
        {active && !recording && stage !== 'preparing' && stage !== 'speaking' && (
          <Button label="Cancel turn" kind="quiet" onPress={() => voice.stop()} />
        )}
        {stage === 'reviewing' && (
          <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Field
              label="Message to send"
              value={voice.draft}
              onChangeText={voice.setDraft}
              multiline
              maxLength={4000}
            />
            <Button
              label="Send to Assistant"
              disabled={!voice.draft.trim() || !online || voice.expired}
              onPress={() => void voice.send()}
            />
            <Button label="Discard draft" kind="quiet" onPress={voice.discard} />
          </View>
        )}
        {resting && voice.recovery && (
          <Button
            label="Check or retry reply"
            kind="outline"
            disabled={!online || voice.expired}
            onPress={() => void voice.recover()}
          />
        )}
        {resting && !voice.recovery && !!voice.draft.trim() && (
          <Button
            label="Send saved draft"
            kind="outline"
            disabled={!online || voice.expired}
            onPress={() => void voice.send()}
          />
        )}
        {!active && stage !== 'reviewing' && voice.canPlay && (
          <Button
            label="Play latest reply"
            icon={Play}
            kind="outline"
            disabled={voice.expired}
            onPress={() => void voice.play()}
          />
        )}
        {!prefs.transcripts && voice.latest?.response && !voice.latest.localOnly && (
          <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Label accent>LATEST REPLY</Label>
            <MarkdownResponse text={voice.latest.response} />
          </View>
        )}
        {voice.turns.at(-1)?.activity && <PluginCard entry={voice.turns.at(-1)!.activity!} />}

        <View style={styles.transcriptHeader}>
          <Label>CONVERSATION</Label>
          <IconButton
            icon={Captions}
            label={prefs.transcripts ? 'Hide transcript' : 'Show transcript'}
            selected={prefs.transcripts}
            disabled={action.busy}
            onPress={() => action.run(() => savePreferences({ voice: { transcript: !prefs.transcripts } }))}
          />
        </View>
        {prefs.transcripts && (
          <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <SectionHeading title="Transcript" />
            {!voice.turns.length && !voice.partial && (
              <Copy tone="muted">
                Sent turns appear here. Conversation retention and memory are managed in Privacy & data.
              </Copy>
            )}
            {voice.turns.slice(showHistory ? -8 : -3).map((turn) => (
              <View style={[styles.turn, { borderColor: colors.border }]} key={turn.id}>
                <Label>YOU</Label>
                <Copy>{turn.prompt}</Copy>
                {!!turn.response && (
                  <>
                    <Label accent>JARVIS</Label>
                    <MarkdownResponse text={turn.response} />
                  </>
                )}
              </View>
            ))}
            {!!voice.partial && (
              <View style={[styles.turn, { borderColor: colors.border }]}>
                <Label accent>JARVIS · REPLYING</Label>
                <Copy>{voice.partial}</Copy>
              </View>
            )}
            {voice.turns.length > 3 && (
              <Button
                label={showHistory ? 'Show fewer turns' : 'Show more turns'}
                kind="quiet"
                onPress={() => setShowHistory((value) => !value)}
              />
            )}
          </View>
        )}
        {voice.conversation && (
          <View style={styles.historyActions}>
            <Button
              label="Open in Assistant"
              kind="quiet"
              disabled={active}
              onPress={() =>
                router.push({ pathname: '/assistant', params: { conversationId: voice.conversation!.id } })
              }
            />
            <Button label="New conversation" kind="quiet" disabled={active} onPress={voice.newConversation} />
          </View>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hero: { alignItems: 'center', marginTop: 56, marginBottom: 25, gap: 10 },
  orbFrame: { alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderWidth: 1 },
  wave: { flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center', height: 34 },
  status: { alignItems: 'center', gap: 6 },
  center: { textAlign: 'center' },
  caption: { textAlign: 'center', alignSelf: 'center', maxWidth: 292, marginTop: 3, fontSize: 13, lineHeight: 19 },
  controls: { flexDirection: 'row', gap: 16, justifyContent: 'center', marginBottom: 10 },
  flow: { gap: 12, marginTop: 20 },
  panel: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 10 },
  transcriptHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  turn: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 9, gap: 5 },
  historyActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
});
