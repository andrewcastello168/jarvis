import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure, errorMessage, type SessionClient } from './session';

type TurnStatus = 'thinking' | 'responding' | 'done' | 'stopped' | 'error';
export type Conversation = {
  id: string; prompt: string; date: string; response: string; status: TurnStatus;
  error?: { code: string; message: string; retryable: boolean };
};

export type AiMetadata = {
  mode: 'disabled' | 'mock' | 'inferhub'; available: boolean;
  provider: { name: string; simulated: boolean } | null;
  activeModel: string | null;
  models: { id: string; name: string; streaming: boolean; structuredOutput: boolean; maxInputTokens: number; maxOutputTokens: number }[];
};

export type UsageWindow = {
  period: 'daily' | 'monthly'; startsAt: string; requests: number; inputTokens: number; outputTokens: number;
  cachedTokens: number; missingUsage: number; estimatedMicros: number; confirmedMicros: number;
  heldMicros: number; reservedMicros: number; limitMicros: number; remainingMicros: number;
};

export type AiUsage = { simulated: boolean; currency: string; windows: UsageWindow[] };

export function useAssistantSession(client: SessionClient, owner: string | undefined, includeContext: boolean) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    setConversations([]);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [owner]);

  function update(id: string, change: (entry: Conversation) => Conversation) {
    setConversations(current => current.map(item => item.id === id ? change(item) : item));
  }

  function startConversation(prompt: string, retryOf?: string) {
    if (!owner || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const id = randomUUID();
    const history = includeContext ? conversations.filter(item => item.status === 'done' && item.id !== retryOf).slice(-6) : [];
    const messages = history.flatMap(item => [
      { role: 'user' as const, content: item.prompt },
      { role: 'assistant' as const, content: item.response.slice(0, 4000) },
    ]);
    messages.push({ role: 'user', content: prompt });
    setConversations(current => [...current.filter(item => item.id !== retryOf).slice(-11),
      { id, prompt, date: new Date().toISOString(), response: '', status: 'thinking' }]);
    void client.streamChat({ requestId: id, messages }, controller.signal, text => {
      if (active.current !== controller || controller.signal.aborted) return;
      update(id, item => ({ ...item, response: item.response + text, status: 'responding' }));
    }).then(() => {
      if (active.current === controller) update(id, item => ({ ...item, status: controller.signal.aborted ? 'stopped' : 'done' }));
    }).catch(error => {
      if (active.current !== controller) return;
      if (controller.signal.aborted) update(id, item => ({ ...item, status: 'stopped' }));
      else update(id, item => ({ ...item, status: 'error', error: {
        code: error instanceof ApiFailure ? error.code : 'NETWORK_ERROR',
        message: errorMessage(error),
        retryable: !(error instanceof ApiFailure) || error.retryable,
      } }));
    }).finally(() => { if (active.current === controller) active.current = null; });
  }

  function stopConversation() { active.current?.abort(); }

  function clearConversations() {
    active.current?.abort();
    active.current = null;
    setConversations([]);
  }

  return { conversations, startConversation, stopConversation, clearConversations };
}
