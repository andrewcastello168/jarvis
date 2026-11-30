import { randomUUID } from 'expo-crypto';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { Conversation, ConversationDetail, Page, Turn } from '../brain';
import { errorMessage, type ChatRequest } from '../session';
import { useJarvis } from '../state';
import { recognition } from './recognition';
import { platformSpeech, speechLanguage, spokenText, voiceChoices } from './speech';

export type Stage = 'idle' | 'permission' | 'listening' | 'recognizing' | 'reviewing' | 'thinking' | 'speaking'
  | 'preparing' | 'interrupted' | 'failed' | 'disconnected';
type Operation = { controller: AbortController; phase: 'permission' | 'listening' | 'recognizing' | 'generation' | 'playback'; recognition?: Promise<string> };
type Submission = { input: ChatRequest; prompt: string };
const maximumSessionMs = 15 * 60000;

export function useVoiceSession(selected: string | undefined) {
  const { account, client, online, prefs } = useJarvis();
  const owner = account?.user.id;
  const voice = account?.preferences.voice;
  const [stage, setStage] = useState<Stage>('idle');
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState('');
  const [partial, setPartial] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [recovery, setRecovery] = useState<Submission>();
  const [muted, setMuted] = useState(false);
  const [expired, setExpired] = useState(false);
  const [interim, setInterim] = useState('');
  const [level, setLevel] = useState<number>();
  const [seconds, setSeconds] = useState(0);
  const [restored, setRestored] = useState(false);
  const [activated, setActivated] = useState(false);
  const active = useRef<Operation | undefined>(undefined);
  const recordingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const elapsedTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const expiryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restartTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const playbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const canRestore = useRef(false);
  const micSession = useRef(false);
  const conversationRef = useRef<Conversation | undefined>(undefined);
  const audioCleanup = useRef<Promise<void> | undefined>(undefined);

  function isCurrent(operation: Operation) {
    return active.current === operation && !operation.controller.signal.aborted;
  }

  function finish(operation: Operation, next: Stage, notice = '') {
    if (!isCurrent(operation)) return;
    active.current = undefined;
    clearTimeout(playbackTimer.current);
    clearTimeout(recordingTimer.current);
    clearInterval(elapsedTimer.current);
    setMessage(notice);
    setStage(next);
  }

  const stop = useCallback((notice?: string, offline = false) => {
    const current = active.current;
    active.current = undefined;
    current?.controller.abort();
    const wasActivated = micSession.current;
    micSession.current = false;
    setActivated(false);
    clearTimeout(restartTimer.current);
    clearTimeout(recordingTimer.current);
    clearInterval(elapsedTimer.current);
    clearTimeout(playbackTimer.current);
    const release = current?.phase === 'playback' ? platformSpeech.stop() : current?.recognition;
    if (release) {
      const closing = Promise.allSettled([audioCleanup.current, release]).then(() => {});
      audioCleanup.current = closing;
      void closing.then(() => { if (audioCleanup.current === closing) audioCleanup.current = undefined; });
    }
    setInterim('');
    setLevel(undefined);
    if (current || offline || wasActivated) {
      setPartial('');
      setMessage(notice ?? 'You can continue with another voice turn.');
      setStage(offline ? 'disconnected' : 'interrupted');
    }
  }, []);

  const disconnect = useCallback(() => {
    canRestore.current = false;
    stop();
    clearTimeout(expiryTimer.current);
  }, [stop]);
  useFocusEffect(useCallback(() => {
    canRestore.current = true;
    return () => {
      canRestore.current = false;
      stop();
    };
  }, [owner, stop]));
  useEffect(() => () => disconnect(), [disconnect, owner]);
  useEffect(() => {
    const leave = AppState.addEventListener('change', next => {
      if (next === 'background' || next === 'inactive' && active.current?.phase !== 'permission') {
        stop('Voice paused when JARVIS left the foreground.');
      }
    });
    const hidden = () => { if (document.hidden) stop('Voice paused when JARVIS left the foreground.'); };
    if (Platform.OS === 'web') document.addEventListener('visibilitychange', hidden);
    return () => {
      leave.remove();
      if (Platform.OS === 'web') document.removeEventListener('visibilitychange', hidden);
    };
  }, [stop]);
  useEffect(() => {
    if (!online) stop('Reconnect to start or continue a voice conversation.', true);
    else {
      setStage(current => current === 'disconnected' ? 'idle' : current);
      setMessage(current => current === 'Reconnect to start or continue a voice conversation.' ? '' : current);
    }
  }, [online, stop]);
  useEffect(() => {
    if (voice?.enabled === false) stop('Voice Mode was disabled.');
  }, [voice?.enabled, stop]);
  useEffect(() => {
    let current = true;
    if (!owner) return;
    const ownerId = owner;
    async function load() {
      const selectedId = selected ?? (await client.requestForUser<Page<Conversation>>(ownerId, '/conversations?channel=voice')).items[0]?.id;
      if (!selectedId || !current) return;
      const detail = await client.requestForUser<ConversationDetail>(ownerId, '/conversations/' + encodeURIComponent(selectedId));
      if (current && detail.channel === 'voice' && !detail.archivedAt) {
        setConversation(detail);
        conversationRef.current = detail;
        setTurns(detail.turns);
      }
    }
    void load().catch(error => {
      if (current && selected) { setMessage(errorMessage(error)); setStage('failed'); }
    }).finally(() => { if (current) setRestored(true); });
    return () => { current = false; };
  }, [client, owner, selected]);

  function startOperation(phase: Operation['phase'], next: Stage) {
    if (active.current) return;
    const operation: Operation = { controller: new AbortController(), phase };
    active.current = operation;
    setMessage('');
    setStage(next);
    return operation;
  }

  function beginExpiry() {
    if (expiryTimer.current) return;
    expiryTimer.current = setTimeout(() => {
      setExpired(true);
      stop('This voice session has ended.');
    }, maximumSessionMs);
  }

  function foreground() {
    return canRestore.current && AppState.currentState !== 'background' &&
      (Platform.OS !== 'web' || typeof document === 'undefined' || !document.hidden);
  }

  async function listen(activate: boolean) {
    if (voice?.enabled === false || !online || expired || !restored || !foreground() || !recognition.supported()) return;
    if (!activate && !micSession.current) return;
    if (activate && active.current?.phase === 'playback') stop();
    const operation = startOperation('permission', 'permission');
    if (!operation) return;
    micSession.current = true;
    setActivated(true);
    beginExpiry();
    setDraft('');
    setPartial('');
    setInterim('');
    setSeconds(0);
    try {
      await audioCleanup.current;
      if (!isCurrent(operation)) return;
      if (!foreground()) { stop('Voice paused when JARVIS left the foreground.'); return; }
      recordingTimer.current = setTimeout(() => {
        if (isCurrent(operation) && operation.phase === 'permission') stop('Your device could not start speech recognition.');
      }, 30000);
      const wait = recognition.listen({
        language: speechLanguage(voice?.language, prefs.profile.language),
        signal: operation.controller.signal,
        onListening: () => {
          if (!isCurrent(operation) || operation.phase !== 'permission') return;
          operation.phase = 'listening';
          setStage('listening');
          const started = Date.now();
          elapsedTimer.current = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 300);
          clearTimeout(recordingTimer.current);
          recordingTimer.current = setTimeout(() => { if (isCurrent(operation)) endRecognition(); }, 59000);
        },
        onRecognizing: () => markRecognizing(operation),
        onInterim: text => { if (isCurrent(operation)) setInterim(text); },
        onLevel: value => { if (isCurrent(operation)) setLevel(value); },
      });
      operation.recognition = wait;
      const text = await wait;
      if (!isCurrent(operation)) return;
      setLevel(undefined);
      setInterim('');
      setDraft(text);
      finish(operation, 'reviewing');
      if (voice?.autoSubmit) void send(text);
    } catch (error) {
      if (!isCurrent(operation)) return;
      micSession.current = false;
      setActivated(false);
      setLevel(undefined);
      setInterim('');
      finish(operation, 'failed', error instanceof Error ? error.message : 'The microphone could not start.');
    }
  }

  function markRecognizing(operation: Operation) {
    if (!isCurrent(operation) || operation.phase !== 'listening') return false;
    operation.phase = 'recognizing';
    setStage('recognizing');
    clearInterval(elapsedTimer.current);
    clearTimeout(recordingTimer.current);
    recordingTimer.current = setTimeout(() => {
      if (isCurrent(operation)) stop('Speech recognition took too long. Try again or type your message.');
    }, 8000);
    return true;
  }

  function endRecognition() {
    const operation = active.current;
    if (!operation || !markRecognizing(operation)) return;
    try { recognition.stop(); } catch { stop('The device could not finish recognition.'); }
  }

  async function dispatch(value: Submission, operation: Operation) {
    setRecovery(value);
    let response = '';
    let localOnly = true;
    let activity: Turn['activity'];
    await client.streamChat(value.input, operation.controller.signal, event => {
      if (!isCurrent(operation)) return;
      if (event.type === 'context') localOnly = false;
      else if (event.type === 'tool') activity = event.activity;
      else response += event.text;
      setPartial(response);
    });
    if (!isCurrent(operation)) return;
    const turn: Turn = { id: value.input.requestId, prompt: value.prompt, response, date: new Date().toISOString(),
      status: 'completed', activity, localOnly };
    setTurns(current => [...current.filter(item => item.id !== turn.id), turn]);
    setRecovery(undefined);
    setDraft('');
    setPartial('');
    finish(operation, 'idle');
    if (voice?.autoPlayback !== false) void play(turn, true);
  }

  async function send(value = draft) {
    const text = value.trim();
    if (!text || text.length > 4000 || !online || expired || !owner || voice?.enabled === false || !foreground()) return;
    const operation = startOperation('generation', 'thinking');
    if (!operation) return;
    try {
      const chat = conversationRef.current ?? await client.requestForUser<Conversation>(owner, '/conversations', { method: 'POST', body: { channel: 'voice' } });
      if (!isCurrent(operation)) return;
      setConversation(chat);
      conversationRef.current = chat;
      await dispatch({ input: { requestId: randomUUID(), conversationId: chat.id, message: text }, prompt: text }, operation);
    } catch (error) {
      if (isCurrent(operation)) setPartial('');
      finish(operation, 'failed', errorMessage(error));
    }
  }

  async function recover() {
    if (!recovery || !online || expired || !owner || voice?.enabled === false || !foreground()) return;
    const operation = startOperation('generation', 'thinking');
    if (!operation) return;
    try {
      const persisted = await client.requestForUser<ConversationDetail>(owner, '/conversations/' + encodeURIComponent(recovery.input.conversationId));
      if (!isCurrent(operation)) return;
      setTurns(persisted.turns);
      const attempt = persisted.turns.find(turn => turn.id === recovery.input.requestId);
      if (attempt?.status === 'completed') {
        setRecovery(undefined);
        setDraft('');
        finish(operation, 'idle');
        if (voice?.autoPlayback !== false) void play(attempt, true);
      } else if (attempt?.status === 'generating') {
        finish(operation, 'interrupted', 'JARVIS is still settling this turn. Check again in a moment.');
      } else if (attempt?.error?.retryable === false) {
        setRecovery(undefined);
        setDraft('');
        finish(operation, 'failed', attempt.error.message);
      } else {
        const input = attempt ? { requestId: randomUUID(), conversationId: persisted.id, retryOf: attempt.id } : recovery.input;
        await dispatch({ ...recovery, input }, operation);
      }
    } catch (error) {
      if (isCurrent(operation)) setPartial('');
      finish(operation, 'failed', errorMessage(error));
    }
  }

  const latest = turns.findLast(turn => turn.status === 'completed');
  async function play(turn = latest, resume = false) {
    const speech = turn && !turn.localOnly && !turn.activity ? spokenText(turn.response) : '';
    if (!speech || muted || expired || voice?.enabled === false || !platformSpeech.available() || !foreground()) return;
    const operation = startOperation('playback', 'preparing');
    if (!operation) return;
    playbackTimer.current = setTimeout(() => {
      if (isCurrent(operation)) stop('The device speech engine did not start.');
    }, 10000);
    try {
      await audioCleanup.current;
      if (!isCurrent(operation)) return;
      const tag = speechLanguage(voice?.language, prefs.profile.language);
      const matches = voiceChoices(await platformSpeech.voices(), tag);
      if (!isCurrent(operation)) return;
      const selected = matches.find(item => item.identifier === voice?.voiceId) ?? matches[0];
      platformSpeech.speak(speech, {
        language: selected?.language ?? tag, voice: selected?.identifier, rate: voice?.rate ?? 1,
        onStart: () => {
          if (!isCurrent(operation)) return;
          clearTimeout(playbackTimer.current);
          setStage('speaking');
          playbackTimer.current = setTimeout(() => {
            if (isCurrent(operation)) stop('Playback stopped after one minute.');
          }, 60000);
        },
        onDone: () => {
          if (!isCurrent(operation)) return;
          finish(operation, 'idle');
          if (resume && voice?.continuous && micSession.current) {
            // Let the speaker tail decay before restarting the microphone.
            restartTimer.current = setTimeout(() => void listen(false), 450);
          }
        },
        onStopped: () => finish(operation, 'interrupted', 'Playback was stopped.'),
        onError: () => finish(operation, 'failed', 'This device could not play the reply. Check its installed speech voices.'),
      });
    } catch {
      finish(operation, 'failed', 'Speech playback is unavailable on this device.');
    }
  }

  function toggleMute() {
    if (!muted && active.current?.phase === 'playback') stop('Playback muted.');
    setMuted(value => !value);
  }

  function discard() {
    setDraft('');
    setStage('idle');
    setMessage('');
  }

  function newConversation() {
    if (active.current) return;
    stop();
    setConversation(undefined);
    conversationRef.current = undefined;
    setTurns([]);
    setRecovery(undefined);
    discard();
  }

  return {
    stage, message, turns, latest, conversation, draft, setDraft, partial, recovery, muted, expired, restored,
    seconds, level, interim, activated, enabled: voice?.enabled !== false, supported: recognition.supported(),
    canPlay: !!latest?.response && !latest.localOnly && !latest.activity && !muted && platformSpeech.available(),
    start: () => void listen(true), endRecognition, stop, disconnect, discard, send, recover,
    play: () => void play(), toggleMute, newConversation,
    edit: () => { if (!active.current) { stop(); setStage('reviewing'); } },
  };
}
