import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { createContext, type PropsWithChildren, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { type Appearance, useAppTheme } from './theme';

export type Profile = { name: string; interests: string[]; goals: string[]; language: string };
type Vote = 'like' | 'dislike';
export type Entry = { id: string; text: string; date: string };
export type Conversation = { id: string; prompt: string; date: string; response: boolean };

type Preferences = {
  appearance: Appearance;
  profile: Profile;
  entered: boolean;
  saved: string[];
  watchlist: string[];
  votes: Partial<Record<string, Vote>>;
  memories: Entry[];
  projects: Entry[];
  transcripts: boolean;
  haptics: boolean;
  plugins: string[];
};

const key = 'jarvis.phase-1a.preferences';
const defaults: Preferences = {
  appearance: 'dark',
  profile: { name: 'Alex', interests: ['Science', 'Design', 'Wellbeing'], goals: ['Stay informed'], language: 'English' },
  entered: false,
  saved: [],
  watchlist: ['earth', 'studio'],
  votes: {},
  memories: [],
  projects: [],
  transcripts: false,
  haptics: true,
  plugins: [],
};

type AppState = ReturnType<typeof useAppTheme> & {
  prefs: Preferences;
  update: (recipe: (current: Preferences) => Preferences) => void;
  ready: boolean;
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

export function AppProvider({ children }: PropsWithChildren) {
  const [prefs, setPrefs] = useState(defaults);
  const [ready, setReady] = useState(false);
  const [online, setOnline] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const theme = useAppTheme(prefs.appearance);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(key).then(value => {
      if (active && value) {
        const saved = JSON.parse(value) as Partial<Preferences>;
        setPrefs({ ...defaults, ...saved, profile: { ...defaults.profile, ...saved.profile } });
      }
    }).catch(() => {
      if (active) setStorageError(true);
    }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (ready) AsyncStorage.setItem(key, JSON.stringify(prefs)).catch(() => setStorageError(true));
  }, [prefs, ready]);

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

  const { colors, mode } = theme;
  const value = useMemo(() => ({
    colors, mode, prefs, update: setPrefs, ready, online, reducedMotion, storageError, conversations,
    startConversation: (prompt: string) => setConversations(current => [
      ...current,
      { id: String(Date.now()), prompt, date: new Date().toISOString(), response: false },
    ]),
    clearConversations: () => setConversations([]),
  }), [colors, mode, prefs, ready, online, reducedMotion, storageError, conversations]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useJarvis() {
  const value = useContext(Context);
  if (!value) throw new Error('JARVIS state requires AppProvider');
  return value;
}
