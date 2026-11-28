import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const storageKey = 'jarvis.phase-1b.refresh';
const web = Platform.OS === 'web';

type Tokens = { userId: string; accessToken: string; refreshToken?: string };
type RequestOptions = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown };

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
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

  async request<T>(path: string, options?: RequestOptions): Promise<T> {
    const initial = this.current;
    if (!initial) throw sessionChanged();
    try {
      return await send<T>(path, options, initial.accessToken);
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'INVALID_SESSION') throw error;
      const refreshed = await this.refresh(initial);
      const current = this.current;
      if (!refreshed || current?.userId !== initial.userId) throw sessionChanged();
      return send<T>(path, options, current.accessToken);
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
