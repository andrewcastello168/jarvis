import * as Network from 'expo-network';
import { createContext, type PropsWithChildren, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, AppState as NativeAppState, Platform } from 'react-native';
import { type Account, type AccountPreferences, type Goal, loadAccount, type PreferenceInput, type Profile, type OnboardingInput } from './account';
import { errorMessage, SessionClient } from './session';
import type { AiMetadata, AiUsage } from './brain';
import { useAppTheme } from './theme';

type AppState = ReturnType<typeof useAppTheme> & {
  account: Account | null;
  prefs: {
    appearance: AccountPreferences['theme'];
    profile: { name: string; language: string; timezone: string };
    transcripts: boolean;
    haptics: boolean;
  };
  ready: boolean;
  restoreError: string;
  restore: () => Promise<void>;
  authenticate: (mode: 'login' | 'register', data: { email: string; password: string; displayName?: string }) => Promise<void>;
  logout: (allDevices: boolean) => Promise<void>;
  saveProfile: (input: Partial<Omit<Profile, 'onboardedAt'>>) => Promise<void>;
  completeOnboarding: (input: OnboardingInput) => Promise<void>;
  savePreferences: (input: PreferenceInput) => Promise<void>;
  saveGoal: (input: Omit<Goal, 'id'>, id?: string) => Promise<void>;
  removeGoal: (id: string) => Promise<void>;
  online: boolean;
  reducedMotion: boolean;
  client: SessionClient;
  ai: { config: () => Promise<AiMetadata>; usage: () => Promise<AiUsage> };
};

const Context = createContext<AppState | null>(null);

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
  const [online, setOnline] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const owner = account?.user.id;
  const ai = useMemo(() => ({
    config: () => client.request<AiMetadata>('/ai/config'),
    usage: () => client.request<AiUsage>('/ai/usage'),
  }), [client]);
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

  const autoZone = account?.profile.timezoneAuto && !!account.profile.onboardedAt;
  const savedZone = account?.profile.timezone;
  useEffect(() => {
    if (!owner || !online || !autoZone) return;
    let active = true;
    let pending = false;
    function syncZone() {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!owner || !timezone || timezone === savedZone || pending) return;
      pending = true;
      void client.requestForUser<Profile>(owner, '/profile', { method: 'PATCH', body: { timezone, deviceSync: true } })
        .then(profile => {
          if (active) setAccount(current => current?.user.id === owner
            ? { ...current, profile: { ...current.profile, timezone: profile.timezone, timezoneAuto: profile.timezoneAuto } } : current);
        }).catch(() => { /* Try again on foreground or reconnect. */ }).finally(() => { pending = false; });
    }
    const listener = NativeAppState.addEventListener('change', state => { if (state === 'active') syncZone(); });
    const visible = () => { if (document.visibilityState === 'visible') syncZone(); };
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.addEventListener('visibilitychange', visible);
    syncZone();
    return () => {
      active = false;
      listener.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visible);
    };
  }, [client, owner, online, savedZone, autoZone]);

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

  return <Context.Provider value={{
    ...theme, account, ready: authReady, restoreError, restore,
    prefs: {
      appearance,
      profile: {
        name: account?.profile.displayName ?? '',
        language: account?.profile.language ?? 'English',
        timezone: account?.profile.timezone ?? 'UTC',
      },
      transcripts: account?.preferences.voice.transcript ?? false,
      haptics: account?.preferences.voice.haptics ?? true,
    },
    authenticate: async (mode, data) => {
      await client.signIn(mode, data);
      setAccount(await loadAccount(client));
      setRestoreError('');
    },
    logout: allDevices => client.logout(allDevices),
    saveProfile: input => mutate<Profile>('/profile', 'PATCH', input, (current, profile) => ({ ...current, profile })),
    completeOnboarding: async body => {
      if (!owner) return;
      const { preferences, ...profile } = await client.requestForUser<Profile & { preferences: AccountPreferences }>(
        owner, '/channels/onboarding/complete', { method: 'POST', body });
      setAccount(current => current?.user.id === owner ? { ...current, profile, preferences } : current);
    },
    savePreferences: input => mutate<AccountPreferences>('/preferences', 'PATCH', input,
      (current, preferences) => ({ ...current, preferences,
        ...(input.deliveryZone && {profile:{...current.profile,timezone:input.deliveryZone,timezoneAuto:false}}) })),
    saveGoal: (input, id) => mutate<Goal>(id ? `/goals/${id}` : '/goals', id ? 'PATCH' : 'POST', input, (current, goal) => ({
      ...current, goals: id ? current.goals.map(item => item.id === id ? goal : item) : [...current.goals, goal],
    })),
    removeGoal: id => mutate<void>(`/goals/${id}`, 'DELETE', undefined,
      current => ({ ...current, goals: current.goals.filter(item => item.id !== id) })),
    online, reducedMotion, ai, client,
  }}>{children}</Context.Provider>;
}

export function useJarvis() {
  const value = useContext(Context);
  if (!value) throw new Error('JARVIS state requires AppProvider');
  return value;
}
