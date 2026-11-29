import { fetch as nativeFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const storageKey = 'jarvis.phase-1b.refresh';
const web = Platform.OS === 'web';

type Tokens = { userId: string; accessToken: string; refreshToken?: string };
type RequestOptions = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown };

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable = status === 0 || status === 429 || status >= 500) { super(message); }
}

function apiBase() {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (web && typeof window !== 'undefined') {
    const { hostname } = window.location;
    if (!['localhost', '127.0.0.1'].includes(hostname)) {
      throw new ApiFailure(0, 'API_URL_REQUIRED', 'Set the API URL for this build.');
    }
    return `http://${hostname}:3100`;
  }
  return Platform.OS === 'android' ? 'http://10.0.2.2:3100' : 'http://localhost:3100';
}

export function errorMessage(error: unknown) {
  return error instanceof ApiFailure ? error.message : 'Unable to complete this action. Try again.';
}

async function send<T>(path: string, options: RequestOptions = {}, accessToken?: string): Promise<T> {
  const base = apiBase();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10000);
  try {
    const response = await fetch(`${base}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: web ? 'include' : 'omit',
      signal: abort.signal,
    });
    if (response.status === 204) return undefined as T;
    const data = await response.json();
    if (!response.ok) {
      throw new ApiFailure(response.status, data.error?.code ?? 'REQUEST_FAILED', data.error?.message ?? 'Unable to complete the request.');
    }
    return data as T;
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure(0, 'NETWORK_ERROR', 'Couldn’t reach JARVIS. Check your connection and try again.');
  } finally { clearTimeout(timer); }
}

export type ChatRequest = { requestId: string; conversationId: string } & ({ message: string } | { retryOf: string });
export type ChatProgress = { type: 'delta'; text: string } | { type: 'context'; sources: string[] } | { type: 'tool'; activity: import('./plugin').PluginActivity };
type ChatEvent = ChatProgress | { type: 'done' } |
  { type: 'error'; error: { code: string; message: string; retryable: boolean } };

async function openChat(input: ChatRequest, accessToken: string, signal: AbortSignal) {
  try {
    const streamFetch = web ? fetch : nativeFetch;
    const response = await streamFetch(`${apiBase()}/ai/chat`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(input),
    });
    if (response.ok) return response;
    const data = await response.json();
    throw new ApiFailure(response.status, data.error?.code ?? 'REQUEST_FAILED', data.error?.message ?? 'Unable to start this request.');
  } catch (error) {
    if (signal.aborted || error instanceof ApiFailure) throw error;
    throw new ApiFailure(0, 'NETWORK_ERROR', 'Couldn’t reach JARVIS. Check your connection and try again.');
  }
}

async function readChat(response: Awaited<ReturnType<typeof openChat>>, signal: AbortSignal, onProgress: (event: ChatProgress) => void) {
  const reader = response.body?.getReader();
  const interrupted = () => new ApiFailure(0, 'STREAM_INTERRUPTED', 'The response was interrupted. You can start a new request.');
  if (!reader) throw interrupted();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 768000) throw interrupted();
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line) as ChatEvent;
        if (event.type === 'done') return;
        if (event.type === 'error') throw new ApiFailure(0, event.error.code, event.error.message, event.error.retryable);
        if (event.type === 'delta' && typeof event.text === 'string' ||
          event.type === 'context' && Array.isArray(event.sources) || event.type === 'tool' && typeof event.activity?.id === 'string') onProgress(event);
        else throw interrupted();
      }
    }
    throw interrupted();
  } catch (error) {
    if (signal.aborted || error instanceof ApiFailure) throw error;
    throw interrupted();
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function sessionChanged() {
  return new ApiFailure(401, 'SESSION_CHANGED', 'Your session changed. Sign in to continue.');
}

export class SessionClient {
  private current: Tokens | null = null;
  private pendingRefresh: Promise<boolean> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly onExpired: () => void) {}

  private serialize<T>(action: () => Promise<T>) {
    const result = this.queue.then(() => {
      if (web && typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request('jarvis-session', action);
      }
      return action();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private async store(tokens: Tokens) {
    this.current = tokens;
    if (!web) {
      if (!tokens.refreshToken) throw sessionChanged();
      await SecureStore.setItemAsync(storageKey, tokens.refreshToken, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    }
  }

  private async clear() {
    this.current = null;
    this.onExpired();
    if (!web) await SecureStore.deleteItemAsync(storageKey).catch(() => {});
  }

  signIn(mode: 'login' | 'register', data: { email: string; password: string; displayName?: string }) {
    return this.serialize(async () => {
      const tokens = await send<Tokens>(`/auth/${mode}`, { method: 'POST', body: data });
      await this.store(tokens);
    });
  }

  restore() {
    return this.refresh();
  }

  private refresh(expected?: Tokens) {
    if (this.pendingRefresh) return this.pendingRefresh;
    this.pendingRefresh = this.serialize(async () => {
      if (expected && this.current?.userId !== expected.userId) throw sessionChanged();
      if (expected && this.current?.accessToken !== expected.accessToken) return true;
      const stored = web ? undefined : this.current?.refreshToken ?? await SecureStore.getItemAsync(storageKey);
      if (!web && !stored) { await this.clear(); return false; }
      try {
        const tokens = await send<Tokens>('/auth/refresh', {
          method: 'POST', body: stored ? { refreshToken: stored } : {},
        });
        if (expected && expected.userId !== tokens.userId) {
          await this.clear();
          throw sessionChanged();
        }
        await this.store(tokens);
        return true;
      } catch (error) {
        if (!(error instanceof ApiFailure) || error.code !== 'INVALID_SESSION') throw error;
        await this.clear();
        return false;
      }
    }).finally(() => { this.pendingRefresh = null; });
    return this.pendingRefresh;
  }

  request<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.withAccess(access => send<T>(path, options, access));
  }

  requestForUser<T>(owner: string, path: string, options?: RequestOptions): Promise<T> {
    if (this.current?.userId !== owner) return Promise.reject(sessionChanged());
    return this.request<T>(path, options);
  }

  transcribe(requestId: string, recording: Blob | ArrayBuffer, contentType: string, signal: AbortSignal) {
    return this.withAccess(async accessToken => {
      signal.throwIfAborted();
      const perform = web ? fetch : nativeFetch;
      try {
        const response = await perform(`${apiBase()}/voice/transcriptions/${requestId}`, {
          method: 'POST', signal, body: recording,
          headers: { 'Content-Type': contentType, Authorization: `Bearer ${accessToken}` },
        });
        const data = await response.json();
        if (!response.ok) throw new ApiFailure(response.status, data.error?.code ?? 'VOICE_FAILED',
          data.error?.message ?? 'Speech recognition could not complete.');
        return data as { transcription: string; language: 'en' | 'id' | null; simulated: boolean };
      } catch (error) {
        if (signal.aborted || error instanceof ApiFailure) throw error;
        throw new ApiFailure(0, 'VOICE_NETWORK', 'The transcription connection was interrupted. Record a new turn to try again.');
      }
    });
  }

  async streamChat(input: ChatRequest, signal: AbortSignal, onProgress: (event: ChatProgress) => void) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timer = setTimeout(cancel, 145_000);
    try {
      const response = await this.withAccess(access => openChat(input, access, controller.signal));
      await readChat(response, controller.signal, onProgress);
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted) {
        throw new ApiFailure(504, 'AI_TIMEOUT', 'Generation timed out. You can try again.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  private async withAccess<T>(execute: (accessToken: string) => Promise<T>): Promise<T> {
    const initial = this.current;
    if (!initial) throw sessionChanged();
    try {
      return await execute(initial.accessToken);
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'INVALID_SESSION') throw error;
      const refreshed = await this.refresh(initial);
      const current = this.current;
      if (!refreshed || current?.userId !== initial.userId) throw sessionChanged();
      return execute(current.accessToken);
    }
  }

  async logout(allDevices: boolean) {
    if (allDevices) {
      await this.request('/auth/logout-all', { method: 'POST' });
      await this.serialize(() => this.clear());
      return;
    }
    return this.serialize(async () => {
      const token = web ? undefined : this.current?.refreshToken ?? await SecureStore.getItemAsync(storageKey);
      await send('/auth/logout', { method: 'POST', body: token ? { refreshToken: token } : {} });
      await this.clear();
    });
  }
}
