import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { createContext, type PropsWithChildren, useContext, useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { type Account, type AccountPreferences, type Goal, type Interest, loadAccount, type OnboardingInput, type PreferenceInput, type Profile } from './account';
import { errorMessage, SessionClient } from './session';
import { useAppTheme } from './theme';

type Vote = 'like' | 'dislike';
export type Entry = { id: string; text: string; date: string };
export type Conversation = { id: string; prompt: string; date: string; response: boolean };
type Preview = {
  saved: string[]; watchlist: string[]; votes: Partial<Record<string, Vote>>;
  memories: Entry[]; projects: Entry[]; plugins: string[];
};

const defaults: Preview = {
  saved: [], watchlist: ['earth', 'studio'], votes: {}, memories: [], projects: [], plugins: [],
};

type AppState = ReturnType<typeof useAppTheme> & {
  account: Account | null;
  prefs: Preview & {
    appearance: AccountPreferences['theme'];
    profile: { name: string; language: string; timezone: string };
    transcripts: boolean;
    haptics: boolean;
  };
  update: (recipe: (current: Preview) => Preview) => void;
  ready: boolean;
  restoreError: string;
  restore: () => Promise<void>;
  authenticate: (mode: 'login' | 'register', data: { email: string; password: string; displayName?: string }) => Promise<void>;
  logout: (allDevices: boolean) => Promise<void>;
  saveProfile: (input: Partial<Omit<Profile, 'onboardedAt'>>) => Promise<void>;
  completeOnboarding: (input: OnboardingInput) => Promise<void>;
  savePreferences: (input: PreferenceInput) => Promise<void>;
  saveInterest: (input: Pick<Interest, 'topic' | 'priority' | 'active'>, id?: string) => Promise<void>;
  saveGoal: (input: Omit<Goal, 'id'>, id?: string) => Promise<void>;
  removeItem: (list: 'interests' | 'goals', id: string) => Promise<void>;
  online: boolean;
  reducedMotion: boolean;
  storageError: boolean;
  conversations: Conversation[];
  startConversation: (prompt: string) => void;
  clearConversations: () => void;
};

const Context = createContext<AppState | null>(null);

export function toggleItem<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter(item => item !== value) : [...items, value];
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    void action().catch(value => setError(errorMessage(value))).finally(() => setBusy(false));
  }
  return { busy, error, run };
}

export function AppProvider({ children }: PropsWithChildren) {
  const [account, setAccount] = useState<Account | null>(null);
  const [client] = useState(() => new SessionClient(() => setAccount(null)));
  const [authReady, setAuthReady] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [local, setLocal] = useState<{ owner: string; preview: Preview } | null>(null);
  const [online, setOnline] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const owner = account?.user.id;
  const previewKey = owner ? `jarvis.phase-1b.preview:${owner}` : null;
  const appearance = account?.preferences.theme ?? 'dark';
  const theme = useAppTheme(appearance);

  async function restore() {
    setAuthReady(false);
    setRestoreError('');
    try {
      if (await client.restore()) setAccount(await loadAccount(client));
    } catch (error) { setRestoreError(errorMessage(error)); }
    finally { setAuthReady(true); }
  }

  useEffect(() => { void restore(); }, []);

  useEffect(() => {
    let active = true;
    setConversations([]);
    setStorageError(false);
    if (!previewKey || !owner) { setLocal(null); return; }
    AsyncStorage.getItem(previewKey).then(value => {
      if (active) setLocal({ owner, preview: value ? { ...defaults, ...JSON.parse(value) } : defaults });
    }).catch(() => {
      if (!active) return;
      setStorageError(true);
      setLocal({ owner, preview: defaults });
    });
    return () => { active = false; };
  }, [owner, previewKey]);

  useEffect(() => {
    if (previewKey && local && local.owner === owner && !storageError) {
      AsyncStorage.setItem(previewKey, JSON.stringify(local.preview)).catch(() => setStorageError(true));
    }
  }, [local, owner, previewKey, storageError]);

  async function mutate<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown,
    apply: (current: Account, response: T) => Account) {
    const result = await client.request<T>(path, { method, body });
    setAccount(current => current && current.user.id === owner ? apply(current, result) : current);
  }

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const updateMotion = () => setReducedMotion(media.matches);
      const updateNetwork = () => setOnline(window.navigator.onLine);
      updateMotion();
      updateNetwork();
      media.addEventListener('change', updateMotion);
      window.addEventListener('online', updateNetwork);
      window.addEventListener('offline', updateNetwork);
      return () => {
        media.removeEventListener('change', updateMotion);
        window.removeEventListener('online', updateNetwork);
        window.removeEventListener('offline', updateNetwork);
      };
    }

    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (active) setReducedMotion(value);
    }).catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    const updateNetwork = (value: Network.NetworkState) => {
      if (active) setOnline(value.isConnected !== false && value.isInternetReachable !== false);
    };
    Network.getNetworkStateAsync().then(updateNetwork).catch(() => {});
    const network = Network.addNetworkStateListener(updateNetwork);
    return () => {
      active = false;
      motion.remove();
      network.remove();
    };
  }, []);

  useEffect(() => {
    if (!conversations.some(item => !item.response)) return;
    const timer = setTimeout(() => {
      setConversations(current => current.map(item => ({ ...item, response: true })));
    }, reducedMotion ? 240 : 900);
    return () => clearTimeout(timer);
  }, [conversations, reducedMotion]);


  return <Context.Provider value={{
    ...theme, account, ready: authReady && (!owner || local?.owner === owner), restoreError, restore,
    prefs: {
      ...(local?.owner === owner ? local?.preview ?? defaults : defaults),
      appearance,
      profile: {
        name: account?.profile.displayName ?? '',
        language: account?.profile.language ?? 'English',
        timezone: account?.profile.timezone ?? 'UTC',
      },
      transcripts: account?.preferences.voice.transcript ?? false,
      haptics: account?.preferences.voice.haptics ?? true,
    },
    update: recipe => setLocal(current => current && current.owner === owner ? { owner, preview: recipe(current.preview) } : current),
    authenticate: async (mode, data) => {
      await client.signIn(mode, data);
      setAccount(await loadAccount(client));
      setRestoreError('');
    },
    logout: allDevices => client.logout(allDevices),
    saveProfile: input => mutate<Profile>('/profile', 'PATCH', input, (current, profile) => ({ ...current, profile })),
    completeOnboarding: async input => {
      await client.request('/profile/onboarding', { method: 'POST', body: input });
      setAccount(await loadAccount(client));
    },
    savePreferences: input => mutate<AccountPreferences>('/preferences', 'PATCH', input,
      (current, preferences) => ({ ...current, preferences })),
    saveInterest: (input, id) => mutate<Interest>(id ? `/interests/${id}` : '/interests', id ? 'PATCH' : 'POST',
      id ? input : { topic: input.topic, priority: input.priority }, (current, interest) => ({
        ...current, interests: id ? current.interests.map(item => item.id === id ? interest : item) : [...current.interests, interest],
      })),
    saveGoal: (input, id) => mutate<Goal>(id ? `/goals/${id}` : '/goals', id ? 'PATCH' : 'POST', input, (current, goal) => ({
      ...current, goals: id ? current.goals.map(item => item.id === id ? goal : item) : [...current.goals, goal],
    })),
    removeItem: (list, id) => mutate<void>(`/${list}/${id}`, 'DELETE', undefined,
      current => ({ ...current, [list]: current[list].filter(item => item.id !== id) })),
    online, reducedMotion, storageError, conversations,
    startConversation: prompt => setConversations(current => [
      ...current,
      { id: String(Date.now()), prompt, date: new Date().toISOString(), response: false },
    ]),
    clearConversations: () => setConversations([]),
  }}>{children}</Context.Provider>;
}

export function useJarvis() {
  const value = useContext(Context);
  if (!value) throw new Error('JARVIS state requires AppProvider');
  return value;
}
