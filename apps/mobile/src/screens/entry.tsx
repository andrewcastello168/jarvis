import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowRight, Check, Eye, EyeOff, Sparkles } from '../icons';
import { useState } from 'react';
import { Keyboard, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { goals, interests, languages } from '../data';
import { Orb, OrbitMark } from '../orb';
import { type Profile, toggleItem, useJarvis } from '../state';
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
  const { colors, update } = useJarvis();
  const { width } = useWindowDimensions();
  const enterDemo = () => {
    update(current => ({ ...current, entered: true }));
    router.replace('/home');
  };

  return <Screen full>
    <View style={styles.welcome}>
      <View style={styles.welcomeHeader}>
        <Brand />
        <Button label="Sign in" kind="quiet" onPress={() => router.push('/login')} />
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
        <Button label="Explore the demo" kind="outline" onPress={enterDemo} />
      </View>
      <View style={[styles.welcomeFoot, { borderColor: colors.border }]}>
        <Copy tone="faint" style={{ fontSize: 12 }}>Preview experience · No account required</Copy>
      </View>
    </View>
  </Screen>;
}

export function Authentication({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const register = mode === 'register';
  const { update } = useJarvis();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const errors = {
    name: register && !name.trim() ? 'Enter a name.' : undefined,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    password: password.length >= 8 ? undefined : 'Enter at least 8 characters.',
  };

  function submit() {
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) return;
    Keyboard.dismiss();
    setShowPreview(true);
  }

  return <Screen full>
    <PageHeading back={<BackButton fallback="/welcome" />} title={register ? 'Make it yours.' : 'Welcome back.'}
      description={register ? 'Set up your JARVIS preview.' : 'Preview the sign-in experience.'} />
    <View style={styles.form}>
      {register && <Field label="Preferred name" placeholder="Alex" autoComplete="name" maxLength={32} value={name} onChangeText={value => { setName(value); setShowPreview(false); }} error={submitted ? errors.name : undefined} />}
      <Field label="Email address" placeholder="you@example.com" autoComplete="email" autoCapitalize="none" autoCorrect={false}
        keyboardType="email-address" value={email} onChangeText={value => { setEmail(value); setShowPreview(false); }} error={submitted ? errors.email : undefined} />
      <Field label="Password" placeholder="At least 8 characters" autoComplete={register ? 'new-password' : 'current-password'}
        secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} value={password} onChangeText={value => { setPassword(value); setShowPreview(false); }}
        onSubmitEditing={submit} returnKeyType="done" error={submitted ? errors.password : undefined}
        after={<IconButton icon={visible ? EyeOff : Eye} label={visible ? 'Hide password' : 'Show password'} onPress={() => setVisible(value => !value)} />} />
      <Button label={register ? 'Preview registration' : 'Preview sign in'} onPress={submit} icon={ArrowRight} />
      {showPreview && <View style={styles.preview}>
        <Notice icon={Check} text="Form validated. Accounts arrive in Phase 1B. These credentials haven’t been saved or sent." />
        <Button label={register ? 'Personalize the demo' : 'Open the demo'} onPress={() => {
          if (register) router.push({ pathname: '/onboarding', params: { name: name.trim() } });
          else {
            update(current => ({ ...current, entered: true }));
            router.replace('/home');
          }
        }} kind="outline" />
      </View>}
      <Button kind="quiet" label={register ? 'Already have an account? Sign in' : 'New to JARVIS? Get started'}
        onPress={() => router.replace(register ? '/login' : '/register')} />
    </View>
  </Screen>;
}

const steps = [
  { title: 'What should I call you?', description: 'I’ll use your preferred name when we catch up.' },
  { title: 'Follow your curiosity.', description: 'Pick any topics you’d like to see in your discoveries.' },
  { title: 'What matters to you?', description: 'Choose goals you want JARVIS to keep in view.' },
  { title: 'Choose your language.', description: 'This preference sets the date format in the preview. Full translation comes later.' },
];

export function Onboarding() {
  const router = useRouter();
  const { name: routeName, editing } = useLocalSearchParams<{ name?: string; editing?: string }>();
  const { colors, prefs, update } = useJarvis();
  const [profile, setProfile] = useState<Profile>(() => editing ? { ...prefs.profile } : {
    name: routeName ?? '',
    interests: [],
    goals: [],
    language: prefs.profile.language,
  });
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const isLast = step === steps.length - 1;

  function advance() {
    if (step === 0 && !profile.name.trim()) {
      setError('Enter the name you’d like JARVIS to use.');
      return;
    }
    setError('');
    Keyboard.dismiss();
    if (!isLast) {
      setStep(value => value + 1);
      return;
    }
    update(current => ({ ...current, entered: true, profile: { ...profile, name: profile.name.trim() } }));
    router.replace(editing ? '/personal' : '/home');
  }

  return <Screen full>
    <View style={styles.onboardingTop}>
      <BackButton fallback="/welcome" />
      <Brand />
      <Label> {step + 1} OF {steps.length} </Label>
    </View>
    <View style={styles.progress} accessibilityLabel={`Step ${step + 1} of ${steps.length}`}>
      {steps.map((entry, index) => <View key={entry.title} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: index <= step ? colors.accent : colors.border }} />)}
    </View>
    <PageHeading title={steps[step].title} description={steps[step].description} />
    <View style={styles.stepContent}>
      {step === 0 && <Field label="Preferred name" placeholder="Alex" maxLength={32} autoCapitalize="words" returnKeyType="next" value={profile.name}
        onChangeText={name => { setProfile(current => ({ ...current, name })); setError(''); }} onSubmitEditing={advance} error={error} />}
      {step === 1 && <View style={styles.options}>
        {interests.map(label => <Option key={label} label={label} selected={profile.interests.includes(label)}
          onPress={() => setProfile(current => ({ ...current, interests: toggleItem(current.interests, label) }))} />)}
      </View>}
      {step === 2 && <View style={styles.options}>
        {goals.map(label => <Option key={label} label={label} selected={profile.goals.includes(label)}
          onPress={() => setProfile(current => ({ ...current, goals: toggleItem(current.goals, label) }))} />)}
      </View>}
      {step === 3 && <View style={styles.options}>
        {languages.map(label => <Option key={label} label={label} selected={profile.language === label}
          onPress={() => setProfile(current => ({ ...current, language: label }))} />)}
      </View>}
    </View>
    <View style={styles.form}>
      <Button label={isLast ? editing ? 'Save preferences' : 'Meet JARVIS' : 'Continue'} icon={isLast ? Sparkles : ArrowRight} onPress={advance} />
      {step > 0 && <Button label="Previous step" kind="quiet" onPress={() => setStep(value => value - 1)} />}
      <Copy tone="faint" style={{ textAlign: 'center', fontSize: 12 }}>Preferences stay on this device.</Copy>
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
  preview: { gap: 4 },
  onboardingTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  progress: { flexDirection: 'row', gap: 5, marginTop: 22, marginBottom: 18 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepContent: { marginBottom: space.xxl },
});
