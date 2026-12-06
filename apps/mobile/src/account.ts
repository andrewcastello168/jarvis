import type { SessionClient } from './session';
import type { Appearance } from './theme';

export type User = { id: string; email: string; createdAt: string };
export type Profile = {
  displayName: string; occupation: string | null; description: string | null;
  language: string; timezone: string; onboardedAt: string | null;
};
export type Interest = { id: string; topic: string; priority: number; active: boolean; origin: string };
export type Goal = { id: string; title: string; description: string | null; priority: number; status: 'active' | 'paused' | 'completed'; targetDate: string | null };
export type AccountPreferences = {
  theme: Appearance; notifications: {
    briefing: boolean; reminders: boolean; briefingTime: string; quietStart: string; quietEnd: string; radarAlerts: boolean;
    personalInsights: boolean; push: boolean; maxDailyAlerts: number; briefingAiConsent: boolean; lockScreenPreview: boolean; skipQuietBriefing: boolean;
  };
  discovery: { explore: boolean }; privacy: { personalization: boolean; radarAiConsent: boolean; sourceDiscoveryConsent: boolean; pluginRoutingAi: boolean; automaticMemory: boolean; memoryAutoConfirm: boolean; conversationRetentionDays: 30 | 90 | 365 };
  voice: { transcript: boolean; haptics: boolean; enabled: boolean; language: 'account' | 'auto' | 'en' | 'id';
    voiceId: string | null; rate: number; autoPlayback: boolean; autoSubmit: boolean; continuous: boolean };
};
export type Account = { user: User; profile: Profile; interests: Interest[]; goals: Goal[]; preferences: AccountPreferences };
export type OnboardingInput = Pick<Profile, 'displayName' | 'language' | 'timezone'> & { occupation?: string | null; interests: string[]; goals: string[]; watchlist?: string[] };
export type PreferenceInput = { [Key in keyof AccountPreferences]?: AccountPreferences[Key] extends object ?
  Partial<AccountPreferences[Key]> : AccountPreferences[Key] };

export async function loadAccount(client: SessionClient): Promise<Account> {
  const [user, profile, interests, goals, preferences] = await Promise.all([
    client.request<User>('/auth/me'), client.request<Profile>('/profile'),
    client.request<Interest[]>('/interests'), client.request<Goal[]>('/goals'),
    client.request<AccountPreferences>('/preferences'),
  ]);
  return { user, profile, interests, goals, preferences };
}
