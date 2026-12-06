import { useRouter } from 'expo-router';
import { ArrowRight, Eye, EyeOff, Sparkles } from '../icons';
import { useCallback, useState } from 'react';
import { Keyboard, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { goals, interests } from '../data';
import { Orb, OrbitMark } from '../orb';
import { useAction, useJarvis } from '../state';
import { useAiResource } from './ai';
import { TopicSuggestions, type PublicTopic } from './topic-discovery';
import { font, space } from '../theme';
import { BackButton, Button, Copy, Display, Field, IconButton, Label, Notice, Option, PageHeading, Screen } from '../ui';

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
  { title: 'Make it personal.', description: 'Tell JARVIS what to call you. You can add your occupation so advice fits the work you do.' },
  { title: 'Follow your curiosity.', description: 'Choose broad interests to help Radar find relevant stories.' },
  { title: 'What matters to you?', description: 'Add goals you want JARVIS to keep in view.' },
  { title: 'Build your watchlist.', description: 'Follow specific topics you want to keep up with.' },
];

const labelKey = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

function ChooseLabels({ options, value, change, label, limit, maxLength }: {
  options: string[]; value: string[]; change: (value: string[]) => void; label: string; limit: number; maxLength: number;
}) {
  const [custom, setCustom] = useState('');
  const available = [...options, ...value.filter(item => !options.some(option => labelKey(option) === labelKey(item)))];
  const has = (item: string) => value.some(entry => labelKey(item) === labelKey(entry));
  const add = () => {
    if (!custom.trim() || has(custom) || value.length >= limit) return;
    change([...value, custom.trim()]);
    setCustom('');
  };
  return <View style={styles.form}>
    <View style={styles.options}>
      {available.map(item => <Option key={item} label={item} selected={has(item)}
        onPress={() => change(has(item) ? value.filter(entry => labelKey(entry) !== labelKey(item)) : value.length < limit ? [...value, item] : value)} />)}
    </View>
    <Field label={label} value={custom} maxLength={maxLength} onChangeText={setCustom} onSubmitEditing={add} returnKeyType="done" />
    <Button label={'Add ' + label.toLowerCase()} kind="outline" disabled={!custom.trim() || has(custom) || value.length >= limit} onPress={add} />
    {value.length >= limit && <Copy tone="muted">You can add up to {limit} here.</Copy>}
  </View>;
}

function ChooseWatchlist({ occupation, interests, goals, value, change }: {
  occupation: string; interests: string[]; goals: string[]; value: string[]; change: (value: string[]) => void;
}) {
  const { client, account } = useJarvis();
  const [query, setQuery] = useState('');
  const personalized = account?.preferences.privacy.personalization !== false;
  const suggestions = useAiResource(useCallback(() => personalized && (occupation || interests.length || goals.length)
    ? client.request<PublicTopic[]>('/topics/suggestions', { method: 'POST', body: { occupation, interests, goals } })
    : Promise.resolve([]), [client, occupation, interests, goals, personalized]));
  const recommended = suggestions.data?.length ? suggestions.data.map(topic => topic.name) : personalized ? interests.slice(0, 5) : [];
  const includes = (name: string) => value.some(item => labelKey(item) === labelKey(name));
  const pick = (name: string) => {
    if (!includes(name) && value.length < 8 && /[\p{L}\p{N}]/u.test(name)) {
      change([...value, name.trim()]);
      setQuery('');
    }
  };
  return <View style={styles.form}>
    <Field label="Search or add a topic" placeholder="For example, Film photography" value={query}
      maxLength={80} returnKeyType="search" onChangeText={setQuery} onSubmitEditing={() => pick(query)} />
    <TopicSuggestions input={query} select={pick} includeExact />
    {!!query.trim() && <Button label="Add topic" kind="outline"
      disabled={includes(query) || value.length >= 8 || !/[\p{L}\p{N}]/u.test(query)} onPress={() => pick(query)} />}
    {!query.trim() && recommended.some(name => !includes(name)) && <>
      <Label accent>TOPICS YOU MIGHT FOLLOW</Label>
      <View style={styles.options}>{recommended.filter(name => !includes(name)).map(name => (
        <Option key={name} label={name} selected={false} onPress={() => pick(name)} />
      ))}</View>
    </>}
    {!!suggestions.error && !query.trim() && <Notice text="Topic suggestions are unavailable. You can still add a topic." />}
    {!!value.length && <>
      <Label accent>SELECTED TOPICS</Label>
      <View style={styles.options}>{value.map(name => <Option key={name} label={name} selected
        onPress={() => change(value.filter(item => item !== name))} />)}</View>
    </>}
    {value.length >= 8 && <Copy tone="muted">You can add more topics in Radar later.</Copy>}
    <Copy tone="muted">New topics stay private. You can choose to look for public sources from Radar.</Copy>
  </View>;
}

export function Onboarding() {
  const { colors, account, online, completeOnboarding, logout } = useJarvis();
  const action = useAction();
  const [profile, setProfile] = useState(() => ({
    displayName: account?.profile.displayName ?? '', occupation: account?.profile.occupation ?? '',
    interests: [] as string[], goals: [] as string[], watchlist: [] as string[],
    language: account?.profile.language ?? 'English',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || account?.profile.timezone || 'UTC',
  }));
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const isLast = step === steps.length - 1;

  function advance(skip = false) {
    if (step === 0 && !profile.displayName.trim()) {
      setError('Enter the name you’d like JARVIS to use.');
      return;
    }
    setError('');
    Keyboard.dismiss();
    if (!isLast) {
      if (skip && step === 1) setProfile(current => ({ ...current, interests: [] }));
      if (skip && step === 2) setProfile(current => ({ ...current, goals: [] }));
      setStep(value => value + 1);
      return;
    }
    action.run(() => completeOnboarding({
      ...profile, displayName: profile.displayName.trim(), occupation: profile.occupation.trim() || null, watchlist: skip ? [] : profile.watchlist,
    }));
  }

  return <Screen full>
    <View style={styles.onboardingTop}>
      <Brand />
      <Label>{step + 1} OF {steps.length}</Label>
    </View>
    <View style={styles.progress} accessibilityLabel={`Step ${step + 1} of ${steps.length}`}>
      {steps.map((entry, index) => <View key={entry.title} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: index <= step ? colors.accent : colors.border }} />)}
    </View>
    <PageHeading title={steps[step].title} description={steps[step].description} />
    <View style={styles.stepContent}>
      {step === 0 && <View style={styles.form}>
        <Field label="Display name" placeholder="Alex" maxLength={64} autoCapitalize="words" value={profile.displayName}
          onChangeText={displayName => { setProfile(current => ({ ...current, displayName })); setError(''); }} error={error} />
        <Field label="Occupation (optional)" placeholder="For example, Photographer" maxLength={120} value={profile.occupation}
          onChangeText={occupation => setProfile(current => ({ ...current, occupation }))} />
        <Copy tone="muted">Device timezone · {profile.timezone}</Copy>
      </View>}
      {step === 1 && <ChooseLabels key="interests" options={interests} value={profile.interests} label="Custom interest" limit={30} maxLength={80}
        change={value => setProfile(current => ({ ...current, interests: value }))} />}
      {step === 2 && <ChooseLabels key="goals" options={goals} value={profile.goals} label="Custom goal" limit={30} maxLength={120}
        change={value => setProfile(current => ({ ...current, goals: value }))} />}
      {step === 3 && <ChooseWatchlist occupation={profile.occupation} interests={profile.interests} goals={profile.goals} value={profile.watchlist}
        change={watchlist => setProfile(current => ({ ...current, watchlist }))} />}
    </View>
    <View style={styles.form}>
      {!online && isLast && <Notice text="Reconnect to save your setup." />}
      {!!action.error && <Notice danger text={action.error} />}
      <Button label={action.busy ? 'Saving your setup…' : isLast ? 'Go to Home' : 'Continue'} disabled={action.busy || isLast && !online}
        icon={isLast ? Sparkles : ArrowRight} onPress={() => advance()} />
      {step > 0 ? <>
        <Button label="Skip for now" disabled={action.busy || isLast && !online} kind="quiet" onPress={() => advance(true)} />
        <Button label="Previous step" disabled={action.busy} kind="quiet" onPress={() => setStep(value => value - 1)} />
      </> : <Button label="Sign out" disabled={action.busy} kind="quiet" onPress={() => action.run(() => logout(false))} />}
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
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepContent: { marginBottom: space.xxl },
});
