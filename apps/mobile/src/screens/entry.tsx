import { useRouter } from 'expo-router';
import { ArrowRight, Eye, EyeOff, Sparkles } from '../icons';
import { useState } from 'react';
import { Keyboard, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Orb, OrbitMark } from '../orb';
import { useAction, useJarvis } from '../state';
import { ChannelPicker, interestSelection, readiness, type Channel, type InterestOption, type Recommendations } from './channels';
import { font, space } from '../theme';
import { BackButton, Button, Copy, Display, Field, IconButton, Label, LoadingView, Notice, Option, PageHeading, Row, Screen } from '../ui';

export function Brand() {
  const { colors } = useJarvis();
  return <View style={styles.brand} accessibilityLabel="JARVIS">
    <OrbitMark size={25} />
    <Text style={[styles.wordmark, { color: colors.ink }]}>JARVIS</Text>
  </View>;
}

export function Welcome() {
  const router = useRouter();
  const { colors, restore, restoreError } = useJarvis();
  const { width } = useWindowDimensions();
  return <Screen full>
    <View style={styles.welcome}>
      <View style={styles.welcomeHeader}>
        <Brand />
      </View>
      <View style={[styles.welcomeArt, { backgroundColor: '#18211C', borderColor: '#334334' }]}>
        <View style={[styles.artCircle, { width: 254, height: 254 }]} />
        <View style={[styles.artCircle, { width: 306, height: 306 }]} />
        <Orb size={Math.min(width * 0.7, 272)} />
      </View>
      <View style={styles.welcomeCopy}>
        <Label accent>YOUR PERSONAL INTELLIGENCE</Label>
        <View>
          <Display size={width < 365 ? 55 : 64}>Make room for</Display>
          <Display size={width < 365 ? 55 : 64} italic accent>what matters.</Display>
        </View>
        <Copy tone="muted" style={styles.welcomeBody}>A quieter place to get informed, collect ideas, and make the most of your day.</Copy>
      </View>
      <View style={styles.welcomeActions}>
        <Button label="Get started" icon={ArrowRight} onPress={() => router.push('/register')} />
        <Button label="Sign in" kind="outline" onPress={() => router.push('/login')} />
        {!!restoreError && <>
          <Notice danger text={restoreError} />
          <Button label="Retry session restoration" kind="quiet" onPress={() => { void restore(); }} />
        </>}
      </View>
      <View style={[styles.welcomeFoot, { borderColor: colors.border }]}>
        <Copy tone="faint" style={{ fontSize: 12 }}>Your profile and preferences are tied to your JARVIS account</Copy>
      </View>
    </View>
  </Screen>;
}

export function Authentication({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const register = mode === 'register';
  const { authenticate } = useJarvis();
  const action = useAction();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const errors = {
    name: register && !name.trim() ? 'Enter a name.' : undefined,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    password: password.length >= 8 ? undefined : 'Enter at least 8 characters.',
  };

  function submit() {
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) return;
    Keyboard.dismiss();
    action.run(() => authenticate(mode, {
      email: email.trim(), password, ...(register ? { displayName: name.trim() } : {}),
    }));
  }

  return <Screen full>
    <PageHeading back={<BackButton fallback="/welcome" />} title={register ? 'Make it yours.' : 'Welcome back.'}
      description={register ? 'Create your JARVIS account.' : 'Sign in to your personal space.'} />
    <View style={styles.form}>
      {register && <Field label="Preferred name" placeholder="Alex" autoComplete="name" maxLength={64} value={name} onChangeText={setName} error={submitted ? errors.name : undefined} />}
      <Field label="Email address" placeholder="you@example.com" autoComplete="email" autoCapitalize="none" autoCorrect={false}
        keyboardType="email-address" maxLength={254} value={email} onChangeText={setEmail} error={submitted ? errors.email : undefined} />
      <Field label="Password" placeholder="At least 8 characters" autoComplete={register ? 'new-password' : 'current-password'}
        secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} maxLength={128} value={password} onChangeText={setPassword}
        onSubmitEditing={submit} returnKeyType="done" error={submitted ? errors.password : undefined}
        after={<IconButton icon={visible ? EyeOff : Eye} label={visible ? 'Hide password' : 'Show password'} onPress={() => setVisible(value => !value)} />} />
      {!!action.error && <Notice danger text={action.error} />}
      <Button label={action.busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'} disabled={action.busy} onPress={submit} icon={ArrowRight} />
      <Button kind="quiet" label={register ? 'Already have an account? Sign in' : 'New to JARVIS? Get started'}
        onPress={() => router.replace(register ? '/login' : '/register')} />
    </View>
  </Screen>;
}

const steps = [
  { title: "Let's get to know you.", description: 'A little about you helps JARVIS understand what matters.' },
  { title: 'What matters to you?', description: 'Follow topics that matter to your work and life.' },
  { title: 'Your channels', description: "We'll keep you informed about the things you care about." },
];

const sameInterest = (left: InterestOption, right: InterestOption) => left.name.toLocaleLowerCase() === right.name.toLocaleLowerCase();

export function Onboarding() {
  const { colors, account, client, online, saveProfile, savePreferences, completeOnboarding, logout } = useJarvis();
  const action = useAction();
  const [profile, setProfile] = useState(() => ({
    displayName: account?.profile.displayName ?? '', occupation: account?.profile.occupation ?? '',
    industry: account?.profile.industry ?? '',
  }));
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState(false);
  const [recommendations, setRecommendations] = useState<Recommendations>();
  const [selected, setSelected] = useState<InterestOption[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [interestConsent, setInterestConsent] = useState(account?.preferences.privacy.interestAiConsent ?? false);
  const [sourceConsent, setSourceConsent] = useState(account?.preferences.privacy.sourceDiscoveryConsent ?? false);
  const [briefing, setBriefing] = useState(account?.preferences.notifications.briefing ?? false);

  async function loadRecommendations() {
    setWarning(false);
    try {
      setRecommendations(await client.request<Recommendations>('/channels/recommendations', { method: 'POST' }));
    } catch {
      setWarning(true);
      setRecommendations(await client.request<Recommendations>('/channels/recommendations').catch(() => undefined));
    }
  }

  function advance() {
    if (step === 0 && !profile.displayName.trim()) {
      setError('Enter the name you’d like JARVIS to use.');
      return;
    }
    setError('');
    Keyboard.dismiss();
    action.run(async () => {
      if (step === 0) {
        await saveProfile({ displayName: profile.displayName.trim(), occupation: profile.occupation.trim() || null,
          industry: profile.industry.trim() || null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || account?.profile.timezone || 'UTC' });
        if (interestConsent !== account?.preferences.privacy.interestAiConsent) {
          await savePreferences({ privacy: { interestAiConsent: interestConsent } });
        }
        await loadRecommendations();
        setStep(1);
      } else if (step === 1) {
        if (sourceConsent !== account?.preferences.privacy.sourceDiscoveryConsent) {
          await savePreferences({ privacy: { sourceDiscoveryConsent: sourceConsent } });
        }
        const confirmed = await client.request<Channel[]>('/channels/onboarding/selections', {
          method: 'POST', body: { selections: selected.map(interestSelection) },
        });
        setChannels(confirmed);
        setStep(2);
      } else {
        if (briefing !== account?.preferences.notifications.briefing) {
          await savePreferences({ notifications: { briefing } });
        }
        await completeOnboarding();
      }
    });
  }

  return <Screen full>
    <View style={styles.onboardingTop}><Brand /><Label>{step + 1} OF {steps.length}</Label></View>
    <View style={styles.progress} accessibilityLabel={`Step ${step + 1} of ${steps.length}`}>
      {steps.map((entry, index) => <View key={entry.title} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: index <= step ? colors.accent : colors.border }} />)}
    </View>
    <PageHeading title={steps[step].title} description={steps[step].description} />
    <View style={styles.stepContent}>
      {step === 0 && <View style={styles.form}>
        <Field label="Your name" placeholder="Alex" maxLength={64} autoCapitalize="words" value={profile.displayName}
          onChangeText={displayName => { setProfile(current => ({ ...current, displayName })); setError(''); }} error={error} />
        <Field label="What do you do? (optional)" placeholder="Backend developer" maxLength={120} value={profile.occupation}
          onChangeText={occupation => setProfile(current => ({ ...current, occupation }))} />
        <Field label="What industry or field are you in? (optional)" placeholder="Information technology" maxLength={120} value={profile.industry}
          onChangeText={industry => setProfile(current => ({ ...current, industry }))} />
        <Option label="Allow AI to suggest and validate interests" selected={interestConsent} onPress={() => setInterestConsent(value => !value)} />
        {interestConsent && <Copy tone="muted">An AI provider can process eligible job and industry terms and public topic labels.</Copy>}
        {action.busy && <><LoadingView /><Copy tone="muted">Preparing your recommendations…</Copy></>}
      </View>}
      {step === 1 && <View style={styles.form}>
        <ChannelPicker recommendations={recommendations} selected={item => selected.some(row => sameInterest(row, item))}
          busy={action.busy} select={item => setSelected(current => current.some(row => sameInterest(row, item))
            ? current.filter(row => !sameInterest(row, item)) : current.length < 30 ? [...current, item] : current)} />
        {warning && <Notice text="Some recommendations are unavailable. You can still search or continue." />}
        <Copy tone="muted" accessibilityLiveRegion="polite">{selected.length} {selected.length === 1 ? 'interest' : 'interests'} selected</Copy>
        {selected.length === 30 && <Notice text="You can follow more channels after setup." />}
        {selected.map(item => <Row key={item.name} title={item.name} trailing={<Button label="Remove" kind="quiet"
          accessibilityLabel={`Remove ${item.name}`} disabled={action.busy} onPress={() => setSelected(current => current.filter(row => !sameInterest(row, item)))} />} />)}
        <Option label="Allow JARVIS to find public sources for followed channels" selected={sourceConsent}
          onPress={() => setSourceConsent(value => !value)} />
      </View>}
      {step === 2 && <View style={styles.form}>
        {channels.length ? channels.map(channel => <Row key={channel.id} title={channel.name} subtitle={readiness[channel.readiness]} />)
          : <Copy tone="muted">You can follow channels any time from Radar.</Copy>}
        <Option label="Enable daily briefing" selected={briefing} onPress={() => setBriefing(value => !value)} />
      </View>}
    </View>
    <View style={styles.form}>
      {!!action.error && <Notice danger text={action.error} />}
      <Button label={action.busy ? 'Please wait…' : step === 2 ? 'Get Started' : 'Continue'} disabled={action.busy || !online}
        icon={step === 2 ? Sparkles : ArrowRight} onPress={advance} />
      {step > 0 ? <Button label="Previous step" disabled={action.busy} kind="quiet" onPress={() => setStep(value => value - 1)} />
        : <Button label="Sign out" disabled={action.busy} kind="quiet" onPress={() => action.run(() => logout(false))} />}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wordmark: { fontFamily: font.bold, fontSize: 19, letterSpacing: 4.1, lineHeight: 26 },
  welcome: { flex: 1, gap: 22 },
  welcomeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  welcomeArt: { position: 'relative', borderWidth: 1, borderRadius: 24, minHeight: 253, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  artCircle: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: 190, borderColor: '#52654B', opacity: 0.5 },
  welcomeCopy: { gap: 12 },
  welcomeBody: { fontSize: 15, lineHeight: 23, maxWidth: 330 },
  welcomeActions: { gap: 9 },
  welcomeFoot: { alignItems: 'center', paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth },
  form: { gap: space.lg },
  onboardingTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  progress: { flexDirection: 'row', gap: 5, marginTop: 22, marginBottom: 18 },
  stepContent: { marginBottom: space.xxl },
});
