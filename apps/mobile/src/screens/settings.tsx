import { AiModels } from './ai';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AudioLines, Bell, CircleAlert, CloudDownload, Earth, Info, LockKeyhole, Palette, Radar, Sparkles, UserRound, type LucideIcon } from '../icons';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { languages } from '../data';
import { useAction, useJarvis } from '../state';
import { type Appearance, space } from '../theme';
import { BackButton, Button, Copy, Notice, Option, PageHeading, Row, Screen, SectionHeading, StateView, Tag } from '../ui';

const settings = [
  { id: 'account', title: 'Account', description: 'Profile and sign-in', icon: UserRound },
  { id: 'appearance', title: 'Appearance', description: 'Light, dark, or system', icon: Palette },
  { id: 'language', title: 'Language', description: 'Your preferred language', icon: Earth },
  { id: 'models', title: 'AI providers and models', description: 'Provider preferences', icon: Sparkles },
  { id: 'voice', title: 'Voice preferences', description: 'Transcript and feedback', icon: AudioLines },
  { id: 'notifications', title: 'Notifications', description: 'Briefings and reminders', icon: Bell },
  { id: 'discovery', title: 'Discovery', description: 'Exploration preferences', icon: Radar },
  { id: 'privacy', title: 'Privacy and security', description: 'Personal context, memory, and chat retention', icon: LockKeyhole },
  { id: 'backup', title: 'Knowledge backup', description: 'Review what a backup would include', icon: CloudDownload },
  { id: 'about', title: 'About', description: 'JARVIS Phase 3', icon: Info },
] as const satisfies readonly { id: string; title: string; description: string; icon: LucideIcon }[];

export function Settings() {
  const router = useRouter();
  return <Screen full>
    <PageHeading title="Settings" description="Make JARVIS work the way you prefer." back={<BackButton />} />
    <SectionHeading title="Your experience" />
    {settings.slice(0, 7).map(item => <Row key={item.id} icon={item.icon} title={item.title} subtitle={item.description}
      onPress={() => router.push({ pathname: '/preference/[id]', params: { id: item.id } })} />)}
    <View style={{ marginTop: space.xl }}><SectionHeading title="Data and app" /></View>
    {settings.slice(7).map(item => <Row key={item.id} icon={item.icon} title={item.title} subtitle={item.description}
      onPress={() => router.push({ pathname: '/preference/[id]', params: { id: item.id } })} />)}
  </Screen>;
}

export function Preference() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { prefs, account, savePreferences, saveProfile, logout } = useJarvis();
  const action = useAction();
  const preferences = account?.preferences;
  const [confirmAll, setConfirmAll] = useState(false);
  const [backup, setBackup] = useState(false);
  const page = settings.find(entry => entry.id === id);

  if (!page) return <Screen full><BackButton fallback="/settings" />
    <StateView icon={CircleAlert} title="Setting unavailable" description="This setting isn’t part of this preview." action="Back to Settings" onPress={() => router.replace('/settings')} />
  </Screen>;

  return <Screen full>
    <PageHeading title={page.title} description={page.description} back={<BackButton fallback="/settings" />} />
    <View style={styles.group}>
      {!!action.error && <Notice danger text={action.error} />}
      {page.id === 'appearance' && <>
        <Copy tone="muted">Choose a theme for your JARVIS experience.</Copy>
        {(['dark', 'light', 'system'] as Appearance[]).map(appearance => <Option key={appearance}
          label={appearance[0].toUpperCase() + appearance.slice(1)}
          selected={prefs.appearance === appearance} onPress={() => action.run(() => savePreferences({ theme: appearance }))} />)}
      </>}
      {page.id === 'language' && <>
        <Copy tone="muted">This updates date formatting now. Translated screens and responses will come later.</Copy>
        {languages.map(language => <Option key={language} label={language} selected={language === prefs.profile.language}
          onPress={() => action.run(() => saveProfile({ language }))} />)}
      </>}
      {page.id === 'voice' && <>
        <Notice icon={AudioLines} text="Voice Mode is a scripted preview. It doesn’t use the microphone." />
        <Option label="Show transcript by default" selected={prefs.transcripts}
          onPress={() => action.run(() => savePreferences({ voice: { transcript: !prefs.transcripts } }))} />
        <Option label="Haptic feedback" selected={prefs.haptics}
          onPress={() => action.run(() => savePreferences({ voice: { haptics: !prefs.haptics } }))} />
        <Button label="Open Voice Mode" kind="outline" icon={AudioLines} onPress={() => router.push('/voice')} />
      </>}
      {page.id === 'account' && <>
        <Row title={prefs.profile.name} subtitle={account?.user.email} icon={UserRound} onPress={() => router.push('/profile-edit')} />
        <Button label="Sign out" kind="outline" disabled={action.busy} onPress={() => action.run(() => logout(false))} />
        {confirmAll && <Notice text="This will sign out every device connected to this account." />}
        <Button label={confirmAll ? 'Confirm sign out on all devices' : 'Sign out on all devices'} kind="quiet" disabled={action.busy}
          onPress={() => { if (confirmAll) action.run(() => logout(true)); else setConfirmAll(true); }} />
        {confirmAll && <Button label="Cancel" kind="quiet" disabled={action.busy} onPress={() => setConfirmAll(false)} />}
      </>}
      {page.id === 'models' && <AiModels />}
      {page.id === 'notifications' && <>
        <Option label="Daily briefing" selected={preferences?.notifications.briefing ?? false}
          onPress={() => action.run(() => savePreferences({ notifications: { briefing: !preferences?.notifications.briefing } }))} />
        <Option label="Personal reminders" selected={preferences?.notifications.reminders ?? false}
          onPress={() => action.run(() => savePreferences({ notifications: { reminders: !preferences?.notifications.reminders } }))} />
        <Notice text="These choices are saved for when notification delivery becomes available." />
      </>}
      {page.id === 'discovery' && <>
        <Option label="Explore related topics" selected={preferences?.discovery.explore ?? true}
          onPress={() => action.run(() => savePreferences({ discovery: { explore: !preferences?.discovery.explore } }))} />
        <Notice text="Allow a small number of recommendations that match part of a topic you follow." />
      </>}
      {page.id === 'privacy' && <>
        <Row title="Profile and preferences" subtitle="Saved to your JARVIS account." icon={LockKeyhole} />
        <Option label="Allow personalization" selected={preferences?.privacy.personalization ?? true}
          onPress={() => action.run(() => savePreferences({ privacy: { personalization: !preferences?.privacy.personalization } }))} />
        <Copy tone="muted">Turning off personalization also hides your personalized Radar feed.</Copy>
        <Option label="Allow AI ranking for Radar" selected={preferences?.privacy.radarAiConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { radarAiConsent: !preferences?.privacy.radarAiConsent } }))} />
        <Copy tone="muted">The provider can receive public article snippets and match labels. Your notes and conversations stay out of Radar scoring.</Copy>
        <Option label="Allow public source discovery" selected={preferences?.privacy.sourceDiscoveryConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { sourceDiscoveryConsent: !preferences?.privacy.sourceDiscoveryConsent } }))} />
        <Copy tone="muted">When you request sources for a public topic, its confirmed label can be processed by the configured AI and search providers.</Copy>
        <Option label="Suggest memories from chat" selected={preferences?.privacy.automaticMemory ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { automaticMemory: !preferences?.privacy.automaticMemory } }))} />
        <Copy tone="muted">Enable this to let the AI provider review eligible statements. Turning it off keeps your existing memories.</Copy>
        {!!preferences?.privacy.automaticMemory && <Option label="Auto-confirm clear preferences" selected={preferences.privacy.memoryAutoConfirm}
          onPress={() => action.run(() => savePreferences({ privacy: { memoryAutoConfirm: !preferences.privacy.memoryAutoConfirm } }))} />}
        <Row title="Manage memories" subtitle="Review, correct, or delete what JARVIS remembers." icon={LockKeyhole}
          onPress={() => router.push({ pathname: '/personal', params: { section: 'Memory' } })} />
        <SectionHeading title="Conversation retention" />
        <Copy tone="muted">Older conversations are hidden. Open History to delete them permanently.</Copy>
        {([30, 90, 365] as const).map(days => <Option key={days} label={`${days} days`}
          selected={(preferences?.privacy.conversationRetentionDays ?? 90) === days}
          onPress={() => action.run(() => savePreferences({ privacy: { conversationRetentionDays: days } }))} />)}
        <Row title="Conversation history" subtitle="Open, archive, or permanently delete transcripts." onPress={() => router.push('/history')} />
        <Notice text="In live mode, the configured provider processes messages and relevant personal context. Deleted records can remain in restricted backups until those backups expire." />

      </>}
      {page.id === 'backup' && <>
        <Notice icon={CloudDownload} text="This preview shows what would be included. It doesn’t create or transfer any files." />
        <Button label={backup ? 'Hide backup contents' : 'Preview backup contents'} kind="outline" onPress={() => setBackup(value => !value)} />
        {backup && <>
          <Row title="Profile and preferences" subtitle="Name, interests, goals, appearance, and language." />
          <Row title="Personal memory and projects" subtitle="Items saved to your JARVIS account." />
          <Row title={`${prefs.saved.length} saved articles`} subtitle="Bookmarks from this preview." />
        </>}
      </>}
      {page.id === 'about' && <>
        <Tag>Version 0.1.0</Tag>
        <Copy>JARVIS is an independent personal intelligence companion. Phase 3 adds saved conversations, personal memory, and projects.</Copy>
      </>}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({ group: { gap: space.md } });
