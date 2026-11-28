import { useLocalSearchParams, useRouter } from 'expo-router';
import { AudioLines, Bell, CircleAlert, CloudDownload, Earth, Info, LockKeyhole, Palette, Settings2, Sparkles, UserRound, type LucideIcon } from '../icons';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { languages } from '../data';
import { useJarvis } from '../state';
import { type Appearance, space } from '../theme';
import { BackButton, Button, Copy, Notice, Option, PageHeading, Row, Screen, SectionHeading, StateView, Tag } from '../ui';

const settings = [
  { id: 'account', title: 'Account', description: 'Profile and sign-in', icon: UserRound },
  { id: 'appearance', title: 'Appearance', description: 'Light, dark, or system', icon: Palette },
  { id: 'language', title: 'Language', description: 'Your preferred language', icon: Earth },
  { id: 'models', title: 'AI providers and models', description: 'Provider preferences', icon: Sparkles },
  { id: 'voice', title: 'Voice preferences', description: 'Transcript and feedback', icon: AudioLines },
  { id: 'notifications', title: 'Notifications', description: 'Briefings and reminders', icon: Bell },
  { id: 'privacy', title: 'Privacy and security', description: 'What stays on this device', icon: LockKeyhole },
  { id: 'backup', title: 'Knowledge backup', description: 'Review what a backup would include', icon: CloudDownload },
  { id: 'about', title: 'About', description: 'JARVIS Phase 1A', icon: Info },
] as const satisfies readonly { id: string; title: string; description: string; icon: LucideIcon }[];

export function Settings() {
  const router = useRouter();
  return <Screen full>
    <PageHeading title="Settings" description="Make JARVIS work the way you prefer." back={<BackButton />} />
    <SectionHeading title="Your experience" />
    {settings.slice(0, 6).map(item => <Row key={item.id} icon={item.icon} title={item.title} subtitle={item.description}
      onPress={() => router.push({ pathname: '/preference/[id]', params: { id: item.id } })} />)}
    <View style={{ marginTop: space.xl }}><SectionHeading title="Data and app" /></View>
    {settings.slice(6).map(item => <Row key={item.id} icon={item.icon} title={item.title} subtitle={item.description}
      onPress={() => router.push({ pathname: '/preference/[id]', params: { id: item.id } })} />)}
  </Screen>;
}

export function Preference() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { prefs, update, conversations } = useJarvis();
  const [backup, setBackup] = useState(false);
  const page = settings.find(entry => entry.id === id);

  if (!page) return <Screen full><BackButton fallback="/settings" />
    <StateView icon={CircleAlert} title="Setting unavailable" description="This setting isn’t part of this preview." action="Back to Settings" onPress={() => router.replace('/settings')} />
  </Screen>;

  return <Screen full>
    <PageHeading title={page.title} description={page.description} back={<BackButton fallback="/settings" />} />
    <View style={styles.group}>
      {page.id === 'appearance' && <>
        <Copy tone="muted">Choose a theme for your JARVIS experience.</Copy>
        {(['dark', 'light', 'system'] as Appearance[]).map(appearance => <Option key={appearance}
          label={appearance[0].toUpperCase() + appearance.slice(1)}
          selected={prefs.appearance === appearance} onPress={() => update(current => ({ ...current, appearance }))} />)}
      </>}
      {page.id === 'language' && <>
        <Copy tone="muted">This updates date formatting now. Translated screens and responses will come later.</Copy>
        {languages.map(language => <Option key={language} label={language} selected={language === prefs.profile.language}
          onPress={() => update(current => ({ ...current, profile: { ...current.profile, language } }))} />)}
      </>}
      {page.id === 'voice' && <>
        <Notice icon={AudioLines} text="Voice Mode is a scripted preview. It doesn’t use the microphone." />
        <Option label="Show transcript by default" selected={prefs.transcripts}
          onPress={() => update(current => ({ ...current, transcripts: !current.transcripts }))} />
        <Option label="Haptic feedback" selected={prefs.haptics}
          onPress={() => update(current => ({ ...current, haptics: !current.haptics }))} />
        <Button label="Open Voice Mode" kind="outline" icon={AudioLines} onPress={() => router.push('/voice')} />
      </>}
      {page.id === 'account' && <>
        <Notice icon={UserRound} text="Accounts arrive in Phase 1B. Your preview profile is stored locally." />
        <Row title={prefs.profile.name} subtitle="Local profile" icon={UserRound}
          onPress={() => router.push({ pathname: '/onboarding', params: { editing: 'true' } })} />
        <Button label="Preview sign in" kind="outline" onPress={() => router.push('/login')} />
        <Button label="Preview registration" kind="outline" onPress={() => router.push('/register')} />
      </>}
      {page.id === 'models' && <>
        <Tag>Planned provider</Tag>
        <Row title="InferHub" subtitle="Provider and model selection will become available with the Brain phase." icon={Sparkles} />
        <Notice text="This build doesn’t make provider requests or accept API keys." />
      </>}
      {page.id === 'notifications' && <>
        <Tag>Preview settings</Tag>
        <Row title="Daily briefing" subtitle="A planned notification for your daily summary." icon={Bell} />
        <Row title="Personal reminders" subtitle="A planned notification for things you choose to track." icon={Bell} />
        <Notice text="JARVIS doesn’t request notification permission in this preview." />
      </>}
      {page.id === 'privacy' && <>
        <Row title="Profile and preferences" subtitle="Stored on this device." icon={LockKeyhole} />
        <Row title="Preview conversations" subtitle={`${conversations.length} in this session. You can clear them in Conversation history.`}
          icon={LockKeyhole} onPress={() => router.push('/history')} />
        <Notice text="No accounts, audio recordings, or external app credentials are collected by this preview." />
      </>}
      {page.id === 'backup' && <>
        <Notice icon={CloudDownload} text="This preview shows what would be included. It doesn’t create or transfer any files." />
        <Button label={backup ? 'Hide backup contents' : 'Preview backup contents'} kind="outline" onPress={() => setBackup(value => !value)} />
        {backup && <>
          <Row title="Profile and preferences" subtitle="Name, interests, goals, appearance, and language." />
          <Row title={`${prefs.memories.length} notes · ${prefs.projects.length} projects`} subtitle="Personal items stored on this device." />
          <Row title={`${prefs.saved.length} saved articles`} subtitle="Bookmarks from this preview." />
        </>}
      </>}
      {page.id === 'about' && <>
        <Tag>Version 0.1.0</Tag>
        <Copy>JARVIS is an independent personal intelligence companion. Phase 1A previews the mobile experience.</Copy>
        <Button label="Revisit welcome" kind="outline" icon={Settings2} onPress={() => router.push('/welcome')} />
      </>}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({ group: { gap: space.md } });
