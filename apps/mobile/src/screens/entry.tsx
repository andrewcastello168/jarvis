import { useRouter } from 'expo-router';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Eye, EyeOff } from '../icons';
import { type PropsWithChildren, useEffect, useState } from 'react';
import { Animated, Keyboard, Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Orb, OrbitMark } from '../orb';
import { useAction, useJarvis } from '../state';
import type { OccupationStatus } from '../account';
import { syncPush } from '../push-platform';
import { interestSelection, openBatch, sameTopic, toggleTopic, type Catalog, type InterestOption, type TopicBatch } from '../topic-batches';
import { ChannelPicker, TopicChips } from './channels';
import { BackgroundFields, DeliveryFields, deviceTimezone, Toggle, validTime } from './profile-fields';
import { font, space } from '../theme';
import { BackButton, Button, Copy, Display, Field, IconButton, Label, LoadingView, Notice, PageHeading, Rule, Screen } from '../ui';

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
      <View style={[styles.welcomeArt, { backgroundColor: '#111831', borderColor: '#283359' }]}>
        <View style={[styles.artCircle, { width: 254, height: 254 }]} />
        <View style={[styles.artCircle, { width: 306, height: 306 }]} />
        <Orb size={Math.min(width * 0.57, 226)} />
      </View>
      <View style={styles.welcomeCopy}>
        <Label accent>YOUR PERSONAL INTELLIGENCE</Label>
        <View>
          <Display size={width < 365 ? 42 : 49}>Stay informed.</Display>
          <Display size={width < 365 ? 42 : 49} italic accent>Stay ahead.</Display>
        </View>
        <Copy tone="muted" style={styles.welcomeBody}>Follow the topics you care about and start each day with a personal briefing.</Copy>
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
  { title: "Let's get to know you.", label: 'Background' },
  { title: 'Make JARVIS yours.', label: 'Topics' },
  { title: 'Stay one step ahead.', label: 'Daily briefing' },
];

function BatchTransition({ children }: PropsWithChildren) {
  const { reducedMotion } = useJarvis();
  const [opacity] = useState(() => new Animated.Value(reducedMotion ? 1 : 0));
  useEffect(() => {
    if (reducedMotion) { opacity.setValue(1); return; }
    const fade = Animated.timing(opacity, { toValue: 1, duration: 190, useNativeDriver: Platform.OS !== 'web' });
    fade.start();
    return () => fade.stop();
  }, [opacity, reducedMotion]);
  return <Animated.View style={[styles.form, { opacity }]}>{children}</Animated.View>;
}

export function Onboarding() {
  const { colors, account, client, online, savePreferences, completeOnboarding, logout } = useJarvis();
  const action = useAction();
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState<OccupationStatus>(account?.profile.occupationStatus ?? 'working');
  const [detail, setDetail] = useState(account?.profile.occupation ?? '');
  const [catalog, setCatalog] = useState<Catalog>({ pages: [], index: 0, context: '' });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [validating, setValidating] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<InterestOption[]>([]);
  const [interestConsent, setInterestConsent] = useState(account?.preferences.privacy.interestAiConsent ?? false);
  const [sourceConsent, setSourceConsent] = useState(account?.preferences.privacy.sourceDiscoveryConsent ?? false);
  const [briefing, setBriefing] = useState(account?.preferences.notifications.briefing ?? false);
  const [time, setTime] = useState(account?.preferences.notifications.briefingTime ?? '');
  const [push, setPush] = useState(account?.preferences.notifications.push ?? false);
  const [zone, setZone] = useState(() => account?.profile.timezoneAuto === false
    ? { timezone: account.profile.timezone, timezoneAuto: false } : { timezone: deviceTimezone(), timezoneAuto: true });
  const background = { occupationStatus: status, occupation: detail.trim() };
  const context = JSON.stringify([background, interestConsent]);
  const page = catalog.context === context ? catalog.pages[catalog.index] : undefined;
  const isSelected = (item: InterestOption) => selected.some(row => sameTopic(row, item));
  const toggle = (item: InterestOption) => setSelected(current => toggleTopic(current, item, page?.followLimit));
  const blocked = action.busy || validating || loading;

  async function showBatch(index: number) {
    if (loading) return;
    setFailed(false);
    setLoading(true);
    try {
      const next = await openBatch(catalog, context, index, exclude =>
        client.request<TopicBatch>('/channels/recommendations', { method: 'POST', body: { batch: true, ...background, exclude } }));
      setCatalog(next);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }

  function advance() {
    Keyboard.dismiss();
    action.run(async () => {
      if (step === 0) {
        // Consent must be recorded before the first optional provider request.
        if (interestConsent !== account?.preferences.privacy.interestAiConsent) {
          await savePreferences({ privacy: { interestAiConsent: interestConsent } });
        }
        setStep(1);
        if (!page) await showBatch(0);
      } else if (step === 1) {
        setStep(2);
      } else {
        await completeOnboarding({ ...background, ...zone, briefing, briefingTime: time, push,
          sourceDiscoveryConsent: sourceConsent, selections: selected.map(interestSelection) });
        if (push && account && Platform.OS !== 'web') {
          void syncPush({ client, owner: account.user.id, enabled: true }, true).catch(() => {});
        }
      }
    });
  }

  const footer = <View style={{ gap: space.sm }}>
    {!!action.error && <Notice danger text={action.error} />}
    <View style={styles.controls}>
      {step > 0 && <IconButton icon={ArrowLeft} label="Previous step" disabled={blocked}
        onPress={() => { Keyboard.dismiss(); setStep(step - 1); }} />}
      <Button label={action.busy && !loading ? 'Please wait…' : step === 2 ? 'Open Radar' : 'Continue'}
        style={{ flex: 1 }} disabled={blocked || !online || step === 0 && !detail.trim() || step === 2 && !validTime(time)} icon={ArrowRight} onPress={advance} />
    </View>
  </View>;

  return <Screen full key={step} footer={footer}>
    <View style={styles.onboardingTop}><Brand /><Label>{step + 1} OF {steps.length}</Label></View>
    <View style={styles.progress} accessibilityLabel={`Step ${step + 1} of ${steps.length}`}>
      {steps.map((entry, index) => <View key={entry.label} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: index <= step ? colors.accent : colors.border }} />)}
    </View>
    <View style={styles.form}>
      <Display size={40}>{steps[step].title}</Display>
      <Copy tone="muted">{['We’ll use your background to personalize your experience.', 'Choose the topics you’d like to keep up with.', 'Get important updates on your schedule.'][step]}</Copy>
      {step === 0 && <>
        <BackgroundFields status={status} setStatus={setStatus} detail={detail} setDetail={setDetail} />
        <Rule />
        <Toggle label="AI topic suggestions" value={interestConsent} onChange={setInterestConsent} />
        <Copy tone="muted">Allow the AI provider to use recognized career terms and check public topics. You can also use the catalog alone.</Copy>
        <Button label="Sign out" disabled={blocked} kind="quiet" onPress={() => action.run(() => logout(false))} />
      </>}
      {step === 1 && <>
        <View style={[styles.summary, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, paddingHorizontal: 14, paddingBottom: expanded ? 14 : 0, borderRadius: 16 }]}>
          <Button label={`Your topics · ${selected.length}`} icon={expanded ? ChevronUp : ChevronDown}
            kind="quiet" style={{ justifyContent: 'space-between', paddingHorizontal: 0 }}
            expanded={expanded} onPress={() => setExpanded(!expanded)} />
          {expanded && (selected.length ? <TopicChips items={selected} selected={isSelected} select={toggle} removing />
            : <Copy tone="muted">Tap a topic below to add it here.</Copy>)}
          {page && selected.length >= page.followLimit && <Notice text={`You've selected ${page.followLimit} topics. Remove one to add another.`} />}
        </View>
        <ChannelPicker selected={isSelected} select={toggle} busy={action.busy || loading} validating={setValidating}>
          {loading ? <LoadingView /> : page && <BatchTransition key={catalog.index}>
            <Label>RECOMMENDED FOR YOU · {catalog.index + 1}</Label>
            <TopicChips items={page.recommended} selected={isSelected} select={toggle} />
            <View style={styles.controls}>
              {catalog.index > 0 && <IconButton icon={ArrowLeft} label="Previous recommendations" onPress={() => void showBatch(catalog.index - 1)} />}
              {page.hasMore && <Button label="Explore more" icon={ArrowRight} kind="outline" style={{ flex: 1 }}
                onPress={() => void showBatch(catalog.index + 1)} />}
            </View>
            {!page.hasMore && <Copy tone="muted">You’ve seen all current suggestions. Search for another topic above.</Copy>}
          </BatchTransition>}
          {failed && <>
            <Notice text="Suggestions couldn’t load. You can still search or continue." />
            <Button kind="quiet" label="Try again" onPress={() => void showBatch(page ? catalog.index + 1 : 0)} />
          </>}
        </ChannelPicker>
        <Rule />
        <Toggle label="Find new public sources" value={sourceConsent} onChange={setSourceConsent} />
        <Copy tone="muted">Allow searches for public topics you follow when coverage is missing.</Copy>
      </>}
      {step === 2 && <>
        <View style={{ backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, padding: 14, borderRadius: 18, gap: 10 }}>
          <Toggle label="Daily briefing" value={briefing} onChange={setBriefing} />
          <DeliveryFields time={time} setTime={setTime} zone={zone} change={setZone} />
          <Copy tone="accent" weight="bold">{!briefing ? 'Daily delivery is off' : validTime(time) ? `Every day at ${time} · ${zone.timezone.replaceAll('_', ' ')}` : 'Choose a delivery time'}</Copy>
        </View>
        <Toggle label="Push notifications" value={push} onChange={setPush} />
        <Copy tone="muted">{Platform.OS === 'web' ? 'Push requires a supported phone. Your inbox works here.' :
          'Your inbox stays available even with push turned off.'}</Copy>
      </>}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wordmark: { fontFamily: font.bold, fontSize: 19, letterSpacing: 4.1, lineHeight: 26 },
  welcome: { flex: 1, gap: 22 },
  welcomeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  welcomeArt: { position: 'relative', borderWidth: 1, borderRadius: 24, minHeight: 190, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  artCircle: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: 190, borderColor: '#697CDF', opacity: 0.5 },
  welcomeCopy: { gap: 12 },
  welcomeBody: { fontSize: 15, lineHeight: 23, maxWidth: 330 },
  welcomeActions: { gap: 9 },
  welcomeFoot: { alignItems: 'center', paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth },
  form: { gap: space.lg },
  onboardingTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  progress: { flexDirection: 'row', gap: 5, marginTop: 22, marginBottom: 18 },
  controls: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  summary: { gap: space.sm },
});
