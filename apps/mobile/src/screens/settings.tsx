import { usePluginCatalog } from './plugins';
import { Memories } from './knowledge';
import { Toggle } from './profile-fields';
import { OrbitMark } from '../orb';
import Constants from 'expo-constants';
import { AiModels, useAiResource } from './ai';
import { VoiceSettings } from './voice-settings';
import { NotificationSettings } from './notification-settings';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Target, CalendarClock, Shield, Orbit, AudioLines,
  Bell,
  ChevronLeft,
  ChevronRight,
  Clock3,
  BookOpen,
  CircleAlert,
  CloudDownload,
  Earth,
  Info,
  LockKeyhole,
  Palette,
  Radar,
  Sparkles,
  UserRound,
  type LucideIcon,
} from '../icons';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { languages } from '../data';
import { useAction, useJarvis } from '../state';
import { type Appearance, space, light, dark } from '../theme';
import {
  BackButton,
  Button,
  Copy,
  Field,
  IconButton,
  useTactile,
  Notice,
  Option,
  PageHeading,
  Row,
  Screen,
  SectionHeading,
  StateView,
  Group,
  ListLink,
  Sheet,
} from '../ui';

const settings = [
  { id: 'account', title: 'Account', description: 'Profile and sign-in', icon: UserRound },
  { id: 'appearance', title: 'Appearance', description: 'Light, dark, or system', icon: Palette },
  { id: 'language', title: 'Language', description: 'Your preferred language', icon: Earth },
  { id: 'models', title: 'AI access', description: 'Your plan and usage', icon: Sparkles },
  {
    id: 'voice',
    title: 'Voice preferences',
    description: 'Language, voices, and microphone privacy',
    icon: AudioLines,
  },
  { id: 'briefing', title: 'Daily briefing', description: 'Time and delivery', icon: Bell },
  { id: 'notifications', title: 'Notifications', description: 'Briefings, alerts, and device delivery', icon: Bell },
  { id: 'discovery', title: 'Discovery', description: 'Public sources and followed channels', icon: Radar },
  {
    id: 'privacy',
    title: 'Privacy & data',
    description: 'Personal context, memory, and chat retention',
    icon: LockKeyhole,
  },
  { id: 'backup', title: 'Knowledge backup', description: 'Review what a backup would include', icon: CloudDownload },
  { id: 'memory', title: 'Memory', description: 'Manage memories', icon: LockKeyhole },
  { id: 'password', title: 'Change password', description: 'Change password', icon: LockKeyhole },
  { id: 'controls', title: 'Personalization', description: 'Privacy controls', icon: LockKeyhole },
  { id: 'about', title: 'About JARVIS', description: 'About JARVIS', icon: Info },
] as const satisfies readonly { id: string; title: string; description: string; icon: LucideIcon }[];

export function Settings() {
  const router = useRouter();
  const { colors, prefs, account } = useJarvis();
  const lapse = usePluginCatalog().data?.find((item) => item.slug === 'lapse');
  const schedule = account?.preferences.notifications;
  const name = prefs.profile.name;
  const open = (id: string) => router.push({ pathname: '/preference/[id]', params: { id } });
  return (
    <Screen>
      <PageHeading title="Settings" />
      <View style={{ gap: 24 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Manage your account"
          onPress={() => open('account')}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}
        >
          <View
            style={{
              backgroundColor: colors.accentWash,
              borderRadius: 28,
              width: 54,
              minHeight: 54,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Copy tone="accent" weight="bold" style={{ fontSize: 18 }}>
              {name
                .split(' ')
                .slice(0, 2)
                .map((p) => p[0])
                .join('')
                .toUpperCase()}
            </Copy>
          </View>
          <View style={{ flex: 1 }}>
            <Copy weight="bold" style={{ fontSize: 17, lineHeight: 25 }}>
              {name}
            </Copy>
            <Copy tone="muted" style={{ fontSize: 13 }}>
              Manage your account
            </Copy>
          </View>
          <ChevronRight size={16} color={colors.muted} />
        </Pressable>
        <Group title="Preferences">
          <ListLink
            title="Appearance"
            icon={Palette}
            value={prefs.appearance[0].toUpperCase() + prefs.appearance.slice(1)}
            onPress={() => open('appearance')}
          />
          <ListLink title="Language" icon={Earth} value={prefs.profile.language} onPress={() => open('language')} />
          <ListLink title="Notifications" icon={Bell} onPress={() => open('notifications')} />
          <ListLink
            last
            title="Daily briefing"
            icon={BookOpen}
            value={schedule?.briefing ? schedule.briefingTime : 'Off'}
            onPress={() => open('briefing')}
          />
        </Group>
        <Group title="Personalization">
          <ListLink title="Interests" icon={Sparkles} onPress={()=>router.push('/interests')} />
          <ListLink title="Followed topics" icon={Radar} onPress={()=>router.push({pathname:'/radar',params:{view:'Following'}})} />
          <ListLink title="Goals" icon={Target} onPress={()=>router.push('/goals')} />
          <ListLink title="Projects" icon={Orbit} onPress={()=>router.push({pathname:'/personal',params:{section:'Projects'}})} />
          <ListLink title="Memory" icon={BookOpen} onPress={()=>open('memory')} />
          <ListLink title="Voice preferences" icon={AudioLines} last onPress={()=>open('voice')} />
        </Group>
        <Group title="Connected apps">
          <ListLink
            last
            icon={Clock3}
            title="Lapse"
            value={lapse?.connected ? 'Connected' : lapse?.reconnect ? 'Reconnect' : undefined}
            onPress={() => router.push('/integration/lapse')}
          />
        </Group>
        <Group title="Activity & security">
          <ListLink title="Automations" icon={CalendarClock} onPress={()=>router.push('/automations')} />
          <ListLink title="Devices and sessions" icon={Shield} onPress={()=>router.push('/sessions')} />
          <ListLink title="Privacy & data" icon={LockKeyhole} onPress={() => open('privacy')} />
          <ListLink last title="About JARVIS" icon={Info} onPress={() => open('about')} />
        </Group>
      </View>
    </Screen>
  );
}

function Password() {
  const { client, logout } = useJarvis();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();
  return (
    <>
      <Field
        label="Current password"
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoComplete="current-password"
      />
      <Field
        label="New password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="new-password"
        maxLength={128}
      />
      <Copy tone="muted">Use at least eight characters. You’ll sign in again on all devices.</Copy>
      {!!action.error && <Notice danger text={action.error} />}
      <Button
        label="Change password"
        disabled={action.busy || !current || password.length < 8 || password === current}
        onPress={() =>
          action.run(async () => {
            await client.request('/account/password', { method: 'PUT', body: { current, password } });
            await logout(false);
          })
        }
      />
    </>
  );
}

function DeleteAccount() {
  const { client } = useJarvis();
  const { data, error, retry } = useAiResource(
    useCallback(() => client.request<{ protected: boolean }>('/account/access'), [client]),
  );
  const [confirm, setConfirm] = useState(false);
  const [password, setPassword] = useState('');
  const action = useAction();
  if (error) return <Button label="Retry account check" kind="outline" onPress={retry} />;
  if (!data) return null;
  if (data.protected) return <Notice text="The system owner account is protected from deletion." />;
  if (!confirm) return <Button label="Delete account" kind="danger" onPress={() => setConfirm(true)} />;
  return (
    <Sheet
      title="Delete your account?"
      close={() => {
        setConfirm(false);
        setPassword('');
      }}
    >
      <Notice
        danger
        text="Permanently delete your profile, private conversations, memories, preferences and subscriptions on all devices. Limited audit and usage records may remain. This cannot be undone."
      />
      <Field
        label="Current password"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
      />
      {!!action.error && <Notice danger text={action.error} />}
      <Button
        label="Permanently delete account"
        kind="danger"
        disabled={action.busy || !password}
        onPress={() =>
          action.run(async () => {
            setPassword('');
            await client.deleteAccount(password);
          })
        }
      />
    </Sheet>
  );
}

export function PreferenceHeader({ title }: { title: string }) {
  const router = useRouter();
  return (
    <View style={styles.header}>
      <IconButton
        plain
        icon={ChevronLeft}
        label="Go back"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
      />
      <Copy weight="bold" accessibilityRole="header" style={styles.title}>
        {title}
      </Copy>
      <View style={{ width: 44 }} />
    </View>
  );
}

function AppearancePage() {
  const { colors, prefs, savePreferences, online } = useJarvis();
  const action = useAction();
  const tactile = useTactile();
  const [focus, setFocus] = useState<Appearance>();
  return (
    <Screen full>
      <PreferenceHeader title="Appearance" />
      {!!action.error && <Notice danger text={action.error} />}
      <Copy weight="bold" style={{ fontSize: 22, lineHeight: 32, marginBottom: 6 }}>
        Choose a theme
      </Copy>
      <Copy tone="muted">Use your device setting or select a theme for JARVIS.</Copy>
      <View style={{ marginTop: 36, flexDirection: 'row', gap: 10 }}>
        {(['system', 'light', 'dark'] as const).map((theme) => {
          const selected = prefs.appearance === theme;
          const label = theme[0].toUpperCase() + theme.slice(1);

          return (
            <Pressable
              key={theme}
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityLabel={label}
              accessibilityHint={theme === 'system' ? 'Follow device appearance' : undefined}
              disabled={action.busy || !online}
              accessibilityState={{ checked: selected, disabled: action.busy || !online }}
              onFocus={() => setFocus(theme)}
              onBlur={() => setFocus(undefined)}
              onPress={() => {
                if (!selected) {
                  tactile();
                  action.run(() => savePreferences({ theme }));
                }
              }}
              style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: 12, opacity: pressed ? 0.7 : 1 })}
            >
              <View
                style={{
                  width: '100%',
                  aspectRatio: 0.7,
                  overflow: 'hidden',
                  borderRadius: 15,
                  borderWidth: 2,
                  padding: 3,
                  borderColor: selected || focus === theme ? colors.accent : colors.border,
                }}
              >
                <View style={{ flex: 1, flexDirection: 'row', overflow: 'hidden', borderRadius: 10 }}>
                  {(theme === 'system' ? [light, dark] : [theme === 'light' ? light : dark]).map((p) => (
                    <View key={p.background} style={{ flex: 1, overflow: 'hidden', backgroundColor: p.background }}>
                      <View
                        style={{
                          position: 'absolute',
                          top: 14,
                          left: theme === 'system' && p === dark ? '-84%' : '9%',
                          width: theme === 'system' ? '166%' : '82%',
                          gap: 7,
                        }}
                      >
                        <View
                          style={{
                            width: '42%',
                            height: 5,
                            borderRadius: 4,
                            backgroundColor: p.accent,
                            marginBottom: 6,
                          }}
                        />
                        {[0, 1, 2].map((i) => (
                          <View
                            key={i}
                            style={{ height: 21, backgroundColor: p.border, borderRadius: 5, padding: 5, gap: 3 }}
                          >
                            <View style={{ width: '54%', height: 2, backgroundColor: p.accent }} />
                            <View style={{ width: '41%', height: 2, backgroundColor: p.accent }} />
                          </View>
                        ))}
                      </View>
                    </View>
                  ))}
                </View>
              </View>
              <Copy weight="bold">{label}</Copy>
              <View
                style={{
                  borderWidth: 1.5,
                  borderColor: selected ? colors.accent : colors.muted,
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  padding: 3,
                }}
              >
                {selected && <View style={{ flex: 1, backgroundColor: colors.accent, borderRadius: 6 }} />}
              </View>
            </Pressable>
          );
        })}
      </View>
    </Screen>
  );
}

export function Preference() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { prefs, account, savePreferences, saveProfile, logout } = useJarvis();
  const action = useAction();
  const preferences = account?.preferences;
  const [confirmAll, setConfirmAll] = useState(false);
  const [clear, setClear] = useState(false);
  const { client } = useJarvis();
  const [backup, setBackup] = useState(false);
  const page = settings.find((entry) => entry.id === id);

  if (!page)
    return (
      <Screen full>
        <BackButton fallback="/settings" />
        <StateView
          icon={CircleAlert}
          title="Setting unavailable"
          description="Choose another setting or open your account."
          action="Back to Settings"
          onPress={() => router.replace('/settings')}
        />
      </Screen>
    );

  if (page.id === 'appearance') return <AppearancePage />;
  return (
    <Screen full>
      <PreferenceHeader title={page.title} />
      <View style={styles.group}>
        {!!action.error && <Notice danger text={action.error} />}
        {page.id === 'language' && (
          <>
            <Copy tone="muted">Choose how dates are displayed.</Copy>
            {languages.map((language) => (
              <Option
                key={language}
                label={language}
                selected={language === prefs.profile.language}
                onPress={() => action.run(() => saveProfile({ language }))}
              />
            ))}
          </>
        )}
        {page.id === 'voice' && (
          <>
            <VoiceSettings busy={action.busy} save={(voice) => action.run(() => savePreferences({ voice }))} />
            <Button label="Open Voice Mode" kind="outline" icon={AudioLines} onPress={() => router.push('/voice')} />
          </>
        )}
        {page.id === 'account' && (
          <>
            <Group>
              <ListLink icon={UserRound} title="Edit profile" onPress={() => router.push('/profile-edit')} />
              <ListLink
                last
                icon={LockKeyhole}
                title="Change password"
                onPress={() => router.push('/preference/password')}
              />
            </Group>
            <Button
              label="Sign out"
              kind="outline"
              disabled={action.busy}
              onPress={() => action.run(() => logout(false))}
            />
            {confirmAll && <Notice text="This will sign out every device connected to this account." />}
            <Button
              label={confirmAll ? 'Confirm sign out on all devices' : 'Sign out on all devices'}
              kind="quiet"
              disabled={action.busy}
              onPress={() => {
                if (confirmAll) action.run(() => logout(true));
                else setConfirmAll(true);
              }}
            />
            {confirmAll && (
              <Button label="Cancel" kind="quiet" disabled={action.busy} onPress={() => setConfirmAll(false)} />
            )}
            <DeleteAccount />
          </>
        )}
        {page.id === 'password' && <Password />}
        {page.id === 'memory' && (
          <>
            <Memories />
            <Button label="Clear all memories" kind="danger" onPress={() => setClear(true)} />
            {clear && (
              <Sheet title="Clear all memories?" close={() => setClear(false)}>
                <Copy>
                  All saved memories and previous versions will be removed. Your conversations will stay in History.
                </Copy>
                <Button
                  label="Clear memories"
                  kind="danger"
                  disabled={action.busy}
                  onPress={() =>
                    action.run(async () => {
                      await client.request('/memories', { method: 'DELETE', body: { confirm: 'CLEAR' } });
                      router.back();
                    })
                  }
                />
              </Sheet>
            )}
          </>
        )}
        {page.id === 'models' && <AiModels />}
        {page.id === 'briefing' && <NotificationSettings schedule />}
        {page.id === 'notifications' && <NotificationSettings />}
        {page.id === 'discovery' && (
          <>
            <Row
              title="Explore interests"
              subtitle="Find channels you’d like to follow."
              onPress={() => router.push({ pathname: '/radar', params: { view: 'Explore' } })}
            />
            <Option
              label="Allow external topic searches"
              selected={preferences?.privacy.sourceDiscoveryConsent ?? false}
              onPress={() =>
                action.run(() =>
                  savePreferences({
                    privacy: { sourceDiscoveryConsent: !preferences?.privacy.sourceDiscoveryConsent },
                  }),
                )
              }
            />
          </>
        )}
        {page.id === 'privacy' && (
          <>
            <Group>
              <Toggle
                label="Personal memory"
                value={preferences?.privacy.personalMemory !== false}
                onChange={(personalMemory) => action.run(() => savePreferences({ privacy: { personalMemory } }))}
              />
              <ListLink title="Manage memories" icon={BookOpen} onPress={() => router.push('/preference/memory')} />
              <ListLink title="Connected apps" icon={Clock3} onPress={() => router.push('/plugins')} />
              <ListLink
                last
                title="Personalization & history"
                icon={LockKeyhole}
                onPress={() => router.push('/preference/controls')}
              />
            </Group>
            <Copy tone="muted">
              Turn off personal memory to pause recall and new suggestions. Saved memories stay in your account.
            </Copy>
          </>
        )}
        {page.id === 'controls' && (
          <>
            <Option
              label="Allow personalization"
              selected={preferences?.privacy.personalization ?? true}
              onPress={() =>
                action.run(() =>
                  savePreferences({ privacy: { personalization: !preferences?.privacy.personalization } }),
                )
              }
            />
            <Copy tone="muted">Turning off personalization also hides your personalized Radar feed.</Copy>
            <Option
              label="Allow AI to suggest and validate interests"
              selected={preferences?.privacy.interestAiConsent ?? false}
              onPress={() =>
                action.run(() =>
                  savePreferences({ privacy: { interestAiConsent: !preferences?.privacy.interestAiConsent } }),
                )
              }
            />
            <Option
              label="Allow AI ranking for Radar"
              selected={preferences?.privacy.radarAiConsent ?? false}
              onPress={() =>
                action.run(() => savePreferences({ privacy: { radarAiConsent: !preferences?.privacy.radarAiConsent } }))
              }
            />
            <Copy tone="muted">
              The provider can receive public article snippets and match labels. Your notes and conversations stay out
              of Radar scoring.
            </Copy>
            <Option
              label="Allow external topic searches"
              selected={preferences?.privacy.sourceDiscoveryConsent ?? false}
              onPress={() =>
                action.run(() =>
                  savePreferences({
                    privacy: { sourceDiscoveryConsent: !preferences?.privacy.sourceDiscoveryConsent },
                  }),
                )
              }
            />
            <Copy tone="muted">
              For missing coverage on a channel you follow, public topic labels can be processed by the configured AI
              and search providers.
            </Copy>
            <Option
              label="Allow AI to choose a read-only plugin view"
              selected={preferences?.privacy.pluginRoutingAi ?? false}
              onPress={() =>
                action.run(() =>
                  savePreferences({ privacy: { pluginRoutingAi: !preferences?.privacy.pluginRoutingAi } }),
                )
              }
            />
            <Copy tone="muted">
              The provider sees allowed tool names and a request category. Messages and plugin records stay in JARVIS
              during this step.
            </Copy>
            <Option
              label="Suggest memories from chat"
              selected={preferences?.privacy.automaticMemory ?? false}
              onPress={() =>
                action.run(() =>
                  savePreferences({ privacy: { automaticMemory: !preferences?.privacy.automaticMemory } }),
                )
              }
            />
            <Copy tone="muted">
              Enable this to let the AI provider review eligible statements. Turning it off keeps your existing
              memories.
            </Copy>
            {!!preferences?.privacy.automaticMemory && (
              <Option
                label="Auto-confirm clear preferences"
                selected={preferences.privacy.memoryAutoConfirm}
                onPress={() =>
                  action.run(() =>
                    savePreferences({ privacy: { memoryAutoConfirm: !preferences.privacy.memoryAutoConfirm } }),
                  )
                }
              />
            )}
            <Row
              title="Manage memories"
              subtitle="Review, correct, or delete what JARVIS remembers."
              icon={LockKeyhole}
              onPress={() => router.push({ pathname: '/personal', params: { section: 'Memory' } })}
            />
            <SectionHeading title="Conversation retention" />
            <Copy tone="muted">Older conversations are hidden. Open History to delete them permanently.</Copy>
            {([30, 90, 365] as const).map((days) => (
              <Option
                key={days}
                label={`${days} days`}
                selected={(preferences?.privacy.conversationRetentionDays ?? 90) === days}
                onPress={() => action.run(() => savePreferences({ privacy: { conversationRetentionDays: days } }))}
              />
            ))}
            <Row
              title="Conversation history"
              subtitle="Open, archive, or permanently delete transcripts."
              onPress={() => router.push('/history')}
            />
            <Notice text="In live mode, the configured provider processes messages and relevant personal context. Deleted records can remain in restricted backups until those backups expire." />
          </>
        )}
        {page.id === 'backup' && (
          <>
            <Notice
              icon={CloudDownload}
              text="This preview shows what would be included. It doesn’t create or transfer any files."
            />
            <Button
              label={backup ? 'Hide backup contents' : 'Preview backup contents'}
              kind="outline"
              onPress={() => setBackup((value) => !value)}
            />
            {backup && (
              <>
                <Row title="Profile and preferences" subtitle="Name, interests, goals, appearance, and language." />
                <Row title="Personal memory and projects" subtitle="Items saved to your JARVIS account." />
                <Row
                  title="Saved articles"
                  subtitle="Review your bookmarked articles in Radar."
                  onPress={() => router.push({ pathname: '/radar', params: { view: 'Saved' } })}
                />
              </>
            )}
          </>
        )}
        {page.id === 'about' && (
          <>
            <View style={{ alignItems: 'center', paddingVertical: 54, gap: 16 }}>
              <OrbitMark size={76} />
              <Copy weight="bold" style={{ letterSpacing: 4 }}>
                JARVIS
              </Copy>
              <Copy tone="muted">Version {Constants.expoConfig?.version}</Copy>
            </View>
            <Row title="Privacy & data" icon={LockKeyhole} onPress={() => router.push('/preference/privacy')} />
          </>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { marginHorizontal: -8, flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
  title: { flex: 1, textAlign: 'center', fontSize: 18, lineHeight: 26 },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 62,
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  group: { gap: space.md },
});
