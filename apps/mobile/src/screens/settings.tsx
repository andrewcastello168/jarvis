import { useChannels } from './channels';
import { AiModels, useAiResource } from './ai';
import { VoiceSettings } from './voice-settings';
import { NotificationSettings } from './notification-settings';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AudioLines, Bell, Check, ChevronLeft, ChevronRight, Puzzle, House, BookOpen, CircleAlert, CloudDownload, Earth, Info, LockKeyhole, Palette, Radar, Sparkles, UserRound, type LucideIcon } from '../icons';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { languages } from '../data';
import { useAction, useJarvis } from '../state';
import { type Appearance, space } from '../theme';
import { BackButton, Button, Copy, Field, IconButton, useTactile, Notice, Option, PageHeading, Row, Screen, SectionHeading, StateView, Tag } from '../ui';

const settings = [
  { id: 'account', title: 'Account', description: 'Profile and sign-in', icon: UserRound },
  { id: 'appearance', title: 'Appearance', description: 'Light, dark, or system', icon: Palette },
  { id: 'language', title: 'Language', description: 'Your preferred language', icon: Earth },
  { id: 'models', title: 'AI access', description: 'Your plan and usage', icon: Sparkles },
  { id: 'voice', title: 'Voice preferences', description: 'Language, voices, and microphone privacy', icon: AudioLines },
  { id: 'briefing', title: 'Daily briefing', description: 'Time and delivery', icon: Bell },
  { id: 'notifications', title: 'Notifications', description: 'Briefings, alerts, and device delivery', icon: Bell },
  { id: 'discovery', title: 'Discovery', description: 'Public sources and followed channels', icon: Radar },
  { id: 'privacy', title: 'Privacy and security', description: 'Personal context, memory, and chat retention', icon: LockKeyhole },
  { id: 'backup', title: 'Knowledge backup', description: 'Review what a backup would include', icon: CloudDownload },
  { id: 'about', title: 'About', description: 'About JARVIS', icon: Info },
] as const satisfies readonly { id: string; title: string; description: string; icon: LucideIcon }[];

export function Settings() {
  const router = useRouter();
  const { colors, prefs, account, logout } = useJarvis();
  const action = useAction();
  const channels = useChannels();
  const schedule = account?.preferences.notifications;
  const name = prefs.profile.name;
  const panel = { paddingHorizontal: 2 };
  const open = (id: string) => router.push({ pathname: '/preference/[id]', params: { id } });
  const rows = (ids: string[]) => settings.filter(item => ids.includes(item.id)).map(item =>
    <Row key={item.id} icon={item.icon} title={item.title} onPress={() => open(item.id)} />);
  return <Screen>
    <PageHeading title="Settings" />
    <View style={{ gap: 22 }}>
      <View style={[panel, { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 14 }]}>
        <View style={{ backgroundColor: colors.accentWash, borderRadius: 26, minWidth: 50, minHeight: 50, alignItems: 'center', justifyContent: 'center' }}>
          <Copy tone="accent" weight="bold">{name.split(' ').slice(0, 2).map(part => part[0]).join('').toUpperCase()}</Copy>
        </View>
        <View style={{ flex: 1 }}>
          <Copy weight="bold" style={{ fontSize: 18, lineHeight: 24 }}>{name}</Copy>
          <Copy tone="muted">{account?.user.email}</Copy>
        </View>
      </View>
      <View>
        <SectionHeading title="Personalization" />
        <View style={panel}>
          <Row icon={UserRound} title="Background" subtitle={account?.profile.occupation || 'Edit your profile'} onPress={() => router.push('/profile-edit')} />
          <Row icon={Radar} title="Followed topics" subtitle={channels.data && channels.data.length + ' following'} onPress={() => router.push('/interests')} />
          <Row icon={Bell} title="Daily briefing" subtitle={schedule?.briefing ?
            schedule.briefingTime + ' · ' + prefs.profile.timezone.replaceAll('_', ' ') : 'Disabled'} onPress={() => open('briefing')} />
        </View>
      </View>
      <View>
        <SectionHeading title="Preferences" />
        <Row icon={Palette} title="Appearance" subtitle={prefs.appearance === 'system' ? 'System' : prefs.appearance === 'dark' ? 'Dark' : 'Light'} onPress={() => open('appearance')} />
        {rows(['language', 'notifications'])}
      </View>
      <View>
        <SectionHeading title="AI & integrations" />
        <View style={panel}>
          {rows(['models', 'voice'])}
          <Row icon={Puzzle} title="Integrations" subtitle="Manage connected apps" onPress={() => router.push('/plugins')} />
        </View>
      </View>
      <View>
        <SectionHeading title="Your workspace" />
        <View style={panel}>
          <Row icon={House} title="Dashboard" onPress={() => router.push('/home')} />
          <Row icon={BookOpen} title="Memory, projects & timeline" onPress={() => router.push('/personal')} />

        </View>
      </View>
      <View>
        <SectionHeading title="Account & data" />
        <View style={panel}>
          <Row icon={UserRound} title="Account" subtitle="Manage sessions or delete your account" onPress={() => open('account')} />
          {rows(['privacy', 'backup', 'about'])}
        </View>
      </View>
      <Button label="Sign out" kind="outline" disabled={action.busy} onPress={() => action.run(() => logout(false))} />
    </View>
  </Screen>;
}

function DeleteAccount() {
  const { client } = useJarvis();
  const { data, error, retry } = useAiResource(useCallback(() => client.request<{ protected: boolean }>('/account/access'), [client]));
  const [confirm, setConfirm] = useState(false);
  const [password, setPassword] = useState('');
  const action = useAction();
  if (error) return <Button label="Retry account check" kind="outline" onPress={retry} />;
  if (!data) return null;
  if (data.protected) return <Notice text="The system owner account is protected from deletion." />;
  if (!confirm) return <Button label="Delete account" kind="danger" onPress={() => setConfirm(true)} />;
  return <>
    <Notice danger text="Permanently delete your profile, private conversations, memories, preferences and subscriptions on all devices. Limited audit and usage records may remain. This cannot be undone." />
    <Field label="Current password" secureTextEntry autoCapitalize="none" autoCorrect={false}
      value={password} onChangeText={setPassword} autoComplete="current-password" />
    {!!action.error && <Notice danger text={action.error} />}
    <Button label="Permanently delete account" kind="danger" disabled={action.busy || !password}
      onPress={() => action.run(async () => { setPassword(''); await client.deleteAccount(password); })} />
    <Button label="Cancel" kind="outline" disabled={action.busy} onPress={() => { setConfirm(false); setPassword(''); }} />
  </>;
}

function PreferenceHeader({ title }: { title: string }) {
  const router = useRouter();
  return <View style={styles.header}>
    <IconButton plain icon={ChevronLeft} label="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/settings')} />
    <Copy weight="bold" accessibilityRole="header" style={styles.title}>{title}</Copy>
    <View style={{ width: 44 }} />
  </View>;
}

function AppearancePage() {
  const { colors, prefs, savePreferences, online } = useJarvis();
  const action = useAction();
  const tactile = useTactile();
  const [focus, setFocus] = useState<Appearance>();
  return <Screen full background={colors.settings}>
    <PreferenceHeader title="Appearance" />
    {!!action.error && <Notice danger text={action.error} />}
    <View style={{ marginTop: 14, paddingHorizontal: 4 }}>
      {(['system', 'light', 'dark'] as const).map(theme => {
        const selected = prefs.appearance === theme;
        const label = theme[0].toUpperCase() + theme.slice(1);
        const Marker = selected ? Check : ChevronRight;
        return <Pressable key={theme} accessibilityRole="radio" aria-checked={selected} accessibilityLabel={label}
          accessibilityHint={theme === 'system' ? 'Follow device appearance' : undefined}
          disabled={action.busy || !online} accessibilityState={{ checked: selected, disabled: action.busy || !online }}
          onFocus={() => setFocus(theme)} onBlur={() => setFocus(undefined)}
          onPress={() => { if (!selected) { tactile(); action.run(() => savePreferences({ theme })); } }}
          style={({ pressed }) => [styles.choice, { backgroundColor: pressed ? colors.raised : 'transparent',
            borderColor: focus === theme && !selected ? colors.accent : colors.divider }]}>
          <Copy weight="semibold" style={{ fontSize: 16, lineHeight: 24 }}>{label}</Copy>
          <View style={{ flex: 1 }}>
            {theme === 'system' && <Copy tone="muted" style={{ textAlign: 'right', fontSize: 13 }}>Follow device appearance</Copy>}
          </View>
          <Marker color={selected ? colors.success : colors.faint} size={selected ? 21 : 17} strokeWidth={1.9} />
        </Pressable>;
      })}
    </View>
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
    <StateView icon={CircleAlert} title="Setting unavailable" description="Choose another setting or open your account." action="Back to Settings" onPress={() => router.replace('/settings')} />
  </Screen>;

  if (page.id === 'appearance') return <AppearancePage />;
  return <Screen full>
    <PreferenceHeader title={page.title} />
    <View style={styles.group}>
      {!!action.error && <Notice danger text={action.error} />}
      {page.id === 'language' && <>
        <Copy tone="muted">This updates date formatting now. Translated screens and responses will come later.</Copy>
        {languages.map(language => <Option key={language} label={language} selected={language === prefs.profile.language}
          onPress={() => action.run(() => saveProfile({ language }))} />)}
      </>}
      {page.id === 'voice' && <>
        <VoiceSettings busy={action.busy} save={voice => action.run(() => savePreferences({ voice }))} />
        <Button label="Open Voice Mode" kind="outline" icon={AudioLines} onPress={() => router.push('/voice')} />
      </>}
      {page.id === 'account' && <>
        <Row title={prefs.profile.name} subtitle={account?.user.email} icon={UserRound} onPress={() => router.push('/profile-edit')} />
        <Button label="Sign out" kind="outline" disabled={action.busy} onPress={() => action.run(() => logout(false))} />
        {confirmAll && <Notice text="This will sign out every device connected to this account." />}
        <Button label={confirmAll ? 'Confirm sign out on all devices' : 'Sign out on all devices'} kind="quiet" disabled={action.busy}
          onPress={() => { if (confirmAll) action.run(() => logout(true)); else setConfirmAll(true); }} />
        {confirmAll && <Button label="Cancel" kind="quiet" disabled={action.busy} onPress={() => setConfirmAll(false)} />}
        <DeleteAccount />
      </>}
      {page.id === 'models' && <AiModels />}
      {page.id === 'briefing' && <NotificationSettings schedule />}
      {page.id === 'notifications' && <NotificationSettings />}
      {page.id === 'discovery' && <>
        <Row title="Explore interests" subtitle="Find channels you’d like to follow."
          onPress={() => router.push({ pathname: '/radar', params: { view: 'Explore' } })} />
        <Option label="Allow external topic searches" selected={preferences?.privacy.sourceDiscoveryConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { sourceDiscoveryConsent: !preferences?.privacy.sourceDiscoveryConsent } }))} />
      </>}
      {page.id === 'privacy' && <>
        <Row title="Profile and preferences" subtitle="Saved to your JARVIS account." icon={LockKeyhole} />
        <Option label="Allow personalization" selected={preferences?.privacy.personalization ?? true}
          onPress={() => action.run(() => savePreferences({ privacy: { personalization: !preferences?.privacy.personalization } }))} />
        <Copy tone="muted">Turning off personalization also hides your personalized Radar feed.</Copy>
        <Option label="Allow AI to suggest and validate interests" selected={preferences?.privacy.interestAiConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { interestAiConsent: !preferences?.privacy.interestAiConsent } }))} />
        <Option label="Allow AI ranking for Radar" selected={preferences?.privacy.radarAiConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { radarAiConsent: !preferences?.privacy.radarAiConsent } }))} />
        <Copy tone="muted">The provider can receive public article snippets and match labels. Your notes and conversations stay out of Radar scoring.</Copy>
        <Option label="Allow external topic searches" selected={preferences?.privacy.sourceDiscoveryConsent ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { sourceDiscoveryConsent: !preferences?.privacy.sourceDiscoveryConsent } }))} />
        <Copy tone="muted">For missing coverage on a channel you follow, public topic labels can be processed by the configured AI and search providers.</Copy>
        <Option label="Allow AI to choose a read-only plugin view" selected={preferences?.privacy.pluginRoutingAi ?? false}
          onPress={() => action.run(() => savePreferences({ privacy: { pluginRoutingAi: !preferences?.privacy.pluginRoutingAi } }))} />
        <Copy tone="muted">The provider sees allowed tool names and a request category. Messages and plugin records stay in JARVIS during this step.</Copy>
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
          <Row title="Saved articles" subtitle="Review your bookmarked articles in Radar."
            onPress={() => router.push({ pathname: '/radar', params: { view: 'Saved' } })} />
        </>}
      </>}
      {page.id === 'about' && <>
        <Tag>Version 0.1.0</Tag>
        <Copy>JARVIS is an independent personal intelligence companion with daily briefings, Radar, and personal context.</Copy>
      </>}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  header: { marginHorizontal: -8, flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
  title: { flex: 1, textAlign: 'center', fontSize: 18, lineHeight: 26 },
  choice: { flexDirection: 'row', alignItems: 'center', minHeight: 62, gap: 12, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  group: { gap: space.md } });
