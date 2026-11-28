import { useRouter } from 'expo-router';
import { ArrowRight, Eye, EyeOff, Sparkles } from '../icons';
import { useState } from 'react';
import { Keyboard, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { goals, interests, languages } from '../data';
import { Orb, OrbitMark } from '../orb';
import { toggleItem, useAction, useJarvis } from '../state';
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
  { title: 'What should I call you?', description: 'I’ll use your preferred name when we catch up.' },
  { title: 'Follow your curiosity.', description: 'Pick topics you’d like to keep in view.' },
  { title: 'What matters to you?', description: 'Choose goals you want JARVIS to keep in view.' },
  { title: 'Language and time.', description: 'Choose your preferred language and timezone for your greeting and dates.' },
];

export function Onboarding() {
  const { colors, account, completeOnboarding, logout } = useJarvis();
  const action = useAction();
  const [profile, setProfile] = useState(() => ({
    displayName: account?.profile.displayName ?? '', interests: [] as string[], goals: [] as string[],
    language: account?.profile.language ?? 'English',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  }));
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const isLast = step === steps.length - 1;

  function advance() {
    if (step === 0 && !profile.displayName.trim()) {
      setError('Enter the name you’d like JARVIS to use.');
      return;
    }
    setError('');
    Keyboard.dismiss();
    if (!isLast) { setStep(value => value + 1); return; }
    action.run(() => completeOnboarding({ ...profile, displayName: profile.displayName.trim(), timezone: profile.timezone.trim() }));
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
      {step === 0 && <Field label="Preferred name" placeholder="Alex" maxLength={64} autoCapitalize="words" returnKeyType="next" value={profile.displayName}
        onChangeText={displayName => { setProfile(current => ({ ...current, displayName })); setError(''); }} onSubmitEditing={advance} error={error} />}
      {step === 1 && <View style={styles.options}>
        {interests.map(label => <Option key={label} label={label} selected={profile.interests.includes(label)}
          onPress={() => setProfile(current => ({ ...current, interests: toggleItem(current.interests, label) }))} />)}
      </View>}
      {step === 2 && <View style={styles.options}>
        {goals.map(label => <Option key={label} label={label} selected={profile.goals.includes(label)}
          onPress={() => setProfile(current => ({ ...current, goals: toggleItem(current.goals, label) }))} />)}
      </View>}
      {step === 3 && <View style={styles.form}>
        <View style={styles.options}>
          {languages.map(label => <Option key={label} label={label} selected={profile.language === label}
            onPress={() => setProfile(current => ({ ...current, language: label }))} />)}
        </View>
        <Field label="Timezone" placeholder="Asia/Bangkok" autoCapitalize="none" autoCorrect={false}
          value={profile.timezone} onChangeText={timezone => setProfile(current => ({ ...current, timezone }))} />
      </View>}
    </View>
    <View style={styles.form}>
      {!!action.error && <Notice danger text={action.error} />}
      <Button label={action.busy ? 'Please wait…' : isLast ? 'Meet JARVIS' : 'Continue'} disabled={action.busy} icon={isLast ? Sparkles : ArrowRight} onPress={advance} />
      {step > 0 ? <Button label="Previous step" disabled={action.busy} kind="quiet" onPress={() => setStep(value => value - 1)} /> :
        <Button label="Sign out" disabled={action.busy} kind="quiet" onPress={() => action.run(() => logout(false))} />}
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
