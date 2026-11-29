import { randomUUID } from 'expo-crypto';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { Conversation, ConversationDetail, Page, Turn } from '../brain';
import { ApiFailure, errorMessage, type ChatRequest } from '../session';
import { useJarvis } from '../state';
import { useCapture } from './capture';
import { CaptureFailure } from './capture-contract';
import { platformSpeech, speechLanguage, spokenText, voiceChoices } from './speech';

export type Stage = 'idle' | 'permission' | 'listening' | 'transcribing' | 'reviewing' | 'thinking' | 'speaking'
  | 'preparing' | 'interrupted' | 'failed' | 'disconnected';
type VoiceStatus = { mode: 'disabled' | 'mock' | 'openai'; enabled: boolean; consentRequired: boolean; maxSeconds: number; maxBytes: number };
type Operation = { controller: AbortController; phase: 'permission' | 'recording' | 'transcription' | 'generation' | 'playback' };
type Submission = { input: ChatRequest; prompt: string };
const maximumSessionMs = 15 * 60000;

export function useVoiceSession(selected: string | undefined) {
  const { account, client, online, prefs } = useJarvis();
  const owner = account?.user.id;
  const voice = account?.preferences.voice;
  const [stage, setStage] = useState<Stage>('idle');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<VoiceStatus>();
  const [draft, setDraft] = useState('');
  const [partial, setPartial] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [recovery, setRecovery] = useState<Submission>();
  const [muted, setMuted] = useState(false);
  const [expired, setExpired] = useState(false);
  const [detected, setDetected] = useState<'en' | 'id' | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [restored, setRestored] = useState(false);
  const [statusRevision, setStatusRevision] = useState(0);
  const active = useRef<Operation | undefined>(undefined);
  const recordingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const elapsedTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const expiryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const playbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const canRestore = useRef(false);
  const audioCleanup = useRef<Promise<void> | undefined>(undefined);

  function isCurrent(operation: Operation) {
    return active.current === operation && !operation.controller.signal.aborted;
  }

  function finish(operation: Operation, next: Stage, notice = '') {
    if (!isCurrent(operation)) return;
    active.current = undefined;
    clearTimeout(playbackTimer.current);
    setMessage(notice);
    setStage(next);
  }

  const stop = useCallback((notice?: string, offline = false) => {
    const current = active.current;
    active.current = undefined;
    current?.controller.abort();
    clearTimeout(recordingTimer.current);
    clearInterval(elapsedTimer.current);
    clearTimeout(playbackTimer.current);
    const shouldRelease = current?.phase === 'permission' || current?.phase === 'recording' || current?.phase === 'transcription';
    const release = current?.phase === 'playback' ? platformSpeech.stop() : shouldRelease ? captureRef.current?.cancel() : undefined;
    if (release) {
      const closing = Promise.allSettled([audioCleanup.current, release]).then(() => {});
      audioCleanup.current = closing;
      void closing.then(() => { if (audioCleanup.current === closing) audioCleanup.current = undefined; });
    }
    if (current || offline) {
      setPartial('');
      setMessage(notice ?? 'You can continue with another voice turn.');
      setStage(offline ? 'disconnected' : 'interrupted');
    }
  }, []);

  const capture = useCapture(() => stop('The microphone was interrupted. Start another recording when ready.'));
  const captureRef = useRef<typeof capture | undefined>(undefined);
  useEffect(() => { captureRef.current = capture; }, [capture]);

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
    if (!owner || !online) return;
    let onScreen = true;
    void client.requestForUser<VoiceStatus>(owner, '/voice/status')
      .then(value => { if (onScreen) setStatus(value); })
      .catch(error => { if (onScreen) { setStatus(undefined); setMessage(errorMessage(error)); setStage('failed'); } });
    return () => { onScreen = false; };
  }, [client, online, owner, statusRevision, voice?.enabled, voice?.externalConsent]);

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
    const operation = { controller: new AbortController(), phase };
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

  async function start() {
    if (!status || !status.enabled || status.mode === 'disabled' || voice?.enabled === false || status.consentRequired || !online || expired || !restored) return;
    const operation = startOperation('permission', 'permission');
    if (!operation) return;
    setDraft('');
    setPartial('');
    setSeconds(0);
    try {
      await audioCleanup.current;
      if (!isCurrent(operation)) return;
      await capture.start(operation.controller.signal);
      if (!isCurrent(operation)) return;
      operation.phase = 'recording';
      setStage('listening');
      beginExpiry();
      const started = Date.now();
      elapsedTimer.current = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 300);
      recordingTimer.current = setTimeout(() => { if (isCurrent(operation)) void endRecording(); }, Math.min(59, status.maxSeconds - 1) * 1000);
    } catch (error) {
      finish(operation, 'failed', error instanceof CaptureFailure ? error.message : 'The microphone could not start. Check permission and device access.');
    }
  }

  async function endRecording() {
    const operation = active.current;
    if (operation?.phase !== 'recording' || !status) return;
    operation.phase = 'transcription';
    clearTimeout(recordingTimer.current);
    clearInterval(elapsedTimer.current);
    setStage('transcribing');
    try {
      const audio = await capture.finish();
      if (!isCurrent(operation)) return;
      if (!audio.bytes || audio.bytes > status.maxBytes) {
        throw new ApiFailure(413, 'VOICE_SIZE', 'This recording could not be uploaded. Try a shorter recording.');
      }
      const timeout = setTimeout(() => {
        if (isCurrent(operation)) stop('Transcription timed out. Record a new turn to try again.');
      }, 42000);
      try {
        const result = await client.transcribe(randomUUID(), audio.body, audio.contentType, operation.controller.signal);
        if (isCurrent(operation)) {
          setDraft(result.transcription);
          setDetected(result.language);
          finish(operation, 'reviewing');
        }
      } finally { clearTimeout(timeout); }
    } catch (error) {
      finish(operation, 'failed', error instanceof CaptureFailure ? error.message : errorMessage(error));
    }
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
  }

  async function send() {
    const text = draft.trim();
    if (!text || text.length > 4000 || !online || expired || !owner || !canRestore.current) return;
    const operation = startOperation('generation', 'thinking');
    if (!operation) return;
    try {
      const chat = conversation ?? await client.requestForUser<Conversation>(owner, '/conversations', { method: 'POST', body: { channel: 'voice' } });
      if (!isCurrent(operation)) return;
      setConversation(chat);
      await dispatch({ input: { requestId: randomUUID(), conversationId: chat.id, message: text }, prompt: text }, operation);
    } catch (error) {
      if (isCurrent(operation)) setPartial('');
      finish(operation, 'failed', errorMessage(error));
    }
  }

  async function recover() {
    if (!recovery || !online || expired || !owner || !canRestore.current) return;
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
  const speakable = latest && !latest.localOnly && !latest.activity ? spokenText(latest.response) : '';
  async function play() {
    if (!speakable || muted || expired || !platformSpeech.available() || !canRestore.current) return;
    const operation = startOperation('playback', 'preparing');
    if (!operation) return;
    playbackTimer.current = setTimeout(() => {
      if (isCurrent(operation)) stop('The device speech engine did not start.');
    }, 10000);
    try {
      await audioCleanup.current;
      if (!isCurrent(operation)) return;
      const tag = speechLanguage(voice?.language === 'auto' ? detected ?? undefined : voice?.language, prefs.profile.language);
      const matches = voiceChoices(await platformSpeech.voices(), tag);
      if (!isCurrent(operation)) return;
      const selected = matches.find(item => item.identifier === voice?.voiceId) ?? matches[0];
      platformSpeech.speak(speakable, {
        language: selected?.language ?? tag, voice: selected?.identifier, rate: voice?.rate ?? 1,
        onStart: () => {
          if (!isCurrent(operation)) return;
          clearTimeout(playbackTimer.current);
          setStage('speaking');
          playbackTimer.current = setTimeout(() => {
            if (isCurrent(operation)) stop('Playback stopped after one minute.');
          }, 60000);
        },
        onDone: () => finish(operation, 'idle'),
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
    setConversation(undefined);
    setTurns([]);
    setRecovery(undefined);
    discard();
  }

  return {
    stage, message, status, turns, conversation, draft, setDraft, partial, recovery, muted, expired, restored,
    seconds, level: capture.level, supported: capture.supported, canPlay: !!speakable && !muted && platformSpeech.available(),
    start, endRecording, stop, disconnect, discard, send, recover, play, toggleMute, newConversation,
    reloadStatus: () => setStatusRevision(value => value + 1),
  };
}
