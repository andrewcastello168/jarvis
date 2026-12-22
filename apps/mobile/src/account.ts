import type { SessionClient } from './session';
import type { Appearance } from './theme';

export type User = { id: string; email: string; createdAt: string };
export type OccupationStatus = 'working' | 'student' | 'self_employed' | 'seeking' | 'other';
export type OnboardingInput = {
  occupationStatus: OccupationStatus; occupation: string; timezone: string; timezoneAuto: boolean;
  briefing: boolean; briefingTime: string; push: boolean; otherInterests: string[];
  selections: ({ topicId: string } | { candidate: string })[];
};
export type Profile = {
  otherInterests: string[]; backgroundName: string | null;
  occupationStatus: OccupationStatus | null; timezoneAuto: boolean;
  displayName: string; occupation: string | null; industry: string | null; description: string | null;
  language: string; timezone: string; onboardedAt: string | null;
};
export type Goal = { id: string; title: string; description: string | null; priority: number; status: 'active' | 'paused' | 'completed'; targetDate: string | null };
export type AccountPreferences = {
  theme: Appearance; briefingConfigured?: boolean; notifications: {
    briefing: boolean; reminders: boolean; briefingTime: string; quietStart: string; quietEnd: string; radarAlerts: boolean;
    personalInsights: boolean; push: boolean; maxDailyAlerts: number; briefingAiConsent: boolean; lockScreenPreview: boolean; skipQuietBriefing: boolean;
  };
  discovery: { explore: boolean }; privacy: { personalMemory?:boolean; personalization: boolean; interestAiConsent: boolean; radarAiConsent: boolean; sourceDiscoveryConsent: boolean; pluginRoutingAi: boolean; automaticMemory: boolean; memoryAutoConfirm: boolean; conversationRetentionDays: 30 | 90 | 365 };
  voice: { transcript: boolean; haptics: boolean; enabled: boolean; language: 'account' | 'auto' | 'en' | 'id';
    voiceId: string | null; rate: number; autoPlayback: boolean; autoSubmit: boolean; continuous: boolean };
};
export type Account = { user: User; profile: Profile; goals: Goal[]; preferences: AccountPreferences };
export type PreferenceInput = { deliveryZone?: string } & { [Key in Exclude<keyof AccountPreferences,'briefingConfigured'>]?: AccountPreferences[Key] extends object ?
  Partial<AccountPreferences[Key]> : AccountPreferences[Key] };

export async function loadAccount(client: SessionClient): Promise<Account> {
  const [user, profile, goals, preferences] = await Promise.all([
    client.request<User>('/auth/me'), client.request<Profile>('/profile'),
    client.request<Goal[]>('/goals'),
    client.request<AccountPreferences>('/preferences'),
  ]);
  return { user, profile, goals, preferences };
}
