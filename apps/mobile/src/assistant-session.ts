import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Conversation, ConversationDetail, Turn } from './brain';
import { ApiFailure, errorMessage, type ChatRequest } from './session';
import { useJarvis } from './state';
import { useAiResource } from './screens/ai';

const pathFor = (id: string, before?: number) => `/conversations/${encodeURIComponent(id)}${before ? `?before=${before}` : ''}`;

export function useConversation() {
  const { client } = useJarvis();
  const { conversationId } = useLocalSearchParams<{ conversationId?: string }>();
  const id = typeof conversationId === 'string' ? conversationId : undefined;
  const router = useRouter();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<{ input: ChatRequest; turn: Turn }>();
  const [sources, setSources] = useState<{ conversationId: string; requestId: string; labels: string[] }>();
  const [older, setOlder] = useState<{ id: string; turns: Turn[]; before: number | null }>();
  const [localError, setLocalError] = useState<string>();
  const load = useCallback(() => id ? client.request<ConversationDetail>(pathFor(id)) : Promise.resolve(null), [client, id]);
  const resource = useAiResource(load);
  const chat = resource.data?.id === id ? resource.data : null;
  const saved = [...(older?.id === id ? older?.turns ?? [] : []), ...(chat?.turns ?? [])];
  const turns = [...new Map(saved.map(turn => [turn.id, turn])).values()];
  const pending = live?.input.conversationId === id ? live?.turn : undefined;
  if (pending) {
    const savedIndex = turns.findIndex(turn => turn.id === pending.id);
    if (savedIndex < 0) turns.push(pending);
    else if (turns[savedIndex].status === 'generating' && busy) turns[savedIndex] = pending;
  }
  const tail = turns.at(-1);
  const visible = turns.filter((turn, index) =>
    !turn.promptId || !turns.slice(index + 1).some(later => later.promptId === turn.promptId));
  const generating = busy || tail?.status === 'generating';
  const before = older && older.id === id ? older.before : chat?.before;
  const pendingRefreshes = useRef(0);
  const poll = !busy && (tail?.status === 'generating' || chat?.memory.processing && pendingRefreshes.current < 10);
  const { retry: refresh } = resource;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { pendingRefreshes.current = 0; }, [id]);
  useEffect(() => {
    if (!poll) return;
    const timer = setTimeout(() => {
      if (tail?.status !== 'generating') pendingRefreshes.current++;
      refresh();
    }, 1200);
    return () => clearTimeout(timer);
  }, [poll, resource.data, refresh, tail?.status]);

  async function send(prompt: string, retry?: Turn) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setSources(undefined);
    setLocalError(undefined);
    pendingRefreshes.current = 0;
    let input: ChatRequest | undefined;
    try {
      let selected = id;
      if (!selected) {
        const created = await client.request<Conversation>('/conversations', { method: 'POST', body: {} });
        selected = created.id;
        if (controller.signal.aborted) return;
        router.setParams({ conversationId: selected });
      }
      const requestId = randomUUID();
      if (retry) {
        const authoritative = await client.request<ConversationDetail>(pathFor(selected));
        const previous = authoritative.turns.find(turn => turn.id === retry.id);
        if (previous?.status === 'completed' || previous?.status === 'generating') { refresh(); return; }
        if (!previous && live?.input.requestId === retry.id) input = live.input;
        else input = { requestId, conversationId: selected, retryOf: retry.id };
      } else input = { requestId, conversationId: selected, message: prompt };
      const submitted = input;
      setLive({ input: submitted, turn: { id: submitted.requestId, prompt, promptId: retry?.promptId ?? undefined,
        date: new Date().toISOString(), response: '', status: 'generating' } });
      await client.streamChat(submitted, controller.signal, event => {
        if (controller.signal.aborted) return;
        if (event.type === 'context') setSources({
          conversationId: submitted.conversationId, requestId: submitted.requestId, labels: event.sources,
        });
        else setLive(current => current?.input === submitted
          ? { ...current, turn: { ...current.turn, ...(event.type === 'tool' ? { activity: event.activity } : { response: current.turn.response + event.text }) } } : current);
      });
      setLive(current => current?.input === submitted ? { ...current, turn: { ...current.turn, status: 'completed' } } : current);
    } catch (error) {
      if (!input) { if (!controller.signal.aborted) setLocalError(errorMessage(error)); }
      else {
        const submitted = input;
        const code = error instanceof ApiFailure ? error.code : 'NETWORK_ERROR';
        setLive(current => current?.input === submitted ? { ...current, turn: { ...current.turn, response: '',
          status: controller.signal.aborted ? 'cancelled' : 'failed', error: controller.signal.aborted ? undefined : {
            code, message: errorMessage(error), retryable: !(error instanceof ApiFailure) || error.retryable,
          },
        } } : current);
      }
    } finally {
      active.current = null;
      setBusy(false);
      refresh();
    }
  }

  async function loadOlder() {
    if (!id || !before) return;
    try {
      const previous = await client.request<ConversationDetail>(pathFor(id, before));
      setOlder(current => ({ id, turns: [...previous.turns, ...(current?.id === id ? current?.turns ?? [] : [])], before: previous.before }));
    } catch (error) { setLocalError(errorMessage(error)); }
  }

  return {
    id, chat, turns: visible, generating, busy,
    sources: sources?.conversationId === id ? sources : undefined,
    loadOlder, hasOlder: !!before, loading: !!id && !chat && !resource.error, error: localError || resource.error,
    refresh, send, stop: () => active.current?.abort(),
  };
}
