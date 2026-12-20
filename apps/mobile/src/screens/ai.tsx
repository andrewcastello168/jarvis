import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { AiMetadata, UsageWindow } from '../brain';
import { Sparkles } from '../icons';
import { errorMessage } from '../session';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Display, Field, Label, LoadingView, Notice, PageHeading, Row, Screen, Tag } from '../ui';

export function useAiResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useFocusEffect(useCallback(() => {
    let active = true;
    setError(undefined);
    void load().then(value => { if (active) setData(value); }).catch(error => {
      if (active) setError(errorMessage(error));
    });
    return () => { active = false; };
  }, [load, attempt]));
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  return { data, error, retry };
}

function Credentials({ data, retry }: { data: AiMetadata; retry: () => void }) {
  const { client } = useJarvis();
  const action = useAction();
  const [selected, choose] = useState('');
  const [key, setKey] = useState('');
  const choices = data.providers ?? [];
  const provider = choices.find(name => name === selected) ?? choices.find(name => name === data.personalProvider) ?? choices[0];
  const update = (remove: boolean) => action.run(async () => {
    await client.request('/account/credential', { method: 'PUT', body: remove ? { remove } : { provider, key: key.trim() } });
    setKey('');
    retry();
  });
  return <>
    {data.access === 'disabled' && <Notice text="AI is disabled for this account." />}
    {data.hasKey && <Copy weight="bold">Personal key saved for {data.personalProvider}</Copy>}
    {data.access === 'byok' && (data.allowByok && provider ? <>
      <Label>PERSONAL API KEY</Label>
      <Copy tone="muted">Only features routed to this provider can use your key. Usage is billed to your provider account.</Copy>
      {choices.map(name => <Button key={name} label={name} selected={name === provider}
        kind={name === provider ? 'primary' : 'outline'} onPress={() => { choose(name); setKey(''); }} />)}
      <Field label="API key" value={key} onChangeText={setKey} secureTextEntry autoComplete="off" autoCapitalize="none" autoCorrect={false} />
      <Button label={data.hasKey ? 'Replace key' : 'Save key'} disabled={key.trim().length < 12 || action.busy} onPress={() => update(false)} />
    </> : <Notice text="Personal keys are unavailable. Check with your administrator." />)}
    {data.hasKey && <Button label="Remove personal key" kind="outline" disabled={action.busy} onPress={() => update(true)} />}
    {!!action.error && <Notice danger text={action.error} />}
  </>;
}

export function AiModels() {
  const router = useRouter();
  const { ai } = useJarvis();
  const { data, error, retry } = useAiResource(ai.config);
  if (error && !data) return <View style={styles.stack}>
    <Notice danger text={error} />
    <Button kind="outline" label="Retry loading AI settings" onPress={retry} />
  </View>;
  if (!data) return <LoadingView />;
  return <View style={styles.stack}>
    <Credentials data={data} retry={retry} />
    <Tag>{data.mode === 'mock' ? 'Local simulation' : data.available ? 'Configured for chat' : 'Unavailable'}</Tag>
    <Row icon={Sparkles} title={data.provider?.name ?? 'AI provider'} subtitle={data.available
      ? 'The server selects an approved model for the Assistant.'
      : 'Assistant chat needs an enabled model and provider configuration.'} />
    {data.models.length > 0 && <View>
      <Label accent>APPROVED MODELS</Label>
      {data.models.map(model => <Row key={model.id} title={model.name}
        subtitle={`${model.id} · ${model.streaming ? 'Streaming' : 'Completion'}${model.structuredOutput ? ' · Structured output' : ''}`}
        trailing={model.id === data.activeModel ? <Tag>Assistant</Tag> : undefined} />)}
    </View>}
    <Notice text={data.mode === 'mock' ? 'The local mock makes no external requests. Its token counts are simulated.' :
      'The configured provider processes messages you send to Assistant. Recent chat may be included when personalization is enabled.'} />
    <Button label="View AI usage" kind="outline" onPress={() => router.push('/ai-usage')} />
  </View>;
}

function dollars(micros: number, currency: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 6 }).format(micros / 1_000_000);
}

function UsagePeriod({ window, currency, simulated }: { window: UsageWindow; currency: string; simulated: boolean }) {
  const { colors } = useJarvis();
  const charged = window.confirmedMicros + window.estimatedMicros + window.heldMicros + window.reservedMicros;
  const progress = window.limitMicros > 0 ? Math.min(100, charged / window.limitMicros * 100) : charged > 0 ? 100 : 0;
  return <View style={[styles.period, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <Label accent>{window.period === 'daily' ? 'TODAY · UTC' : 'THIS MONTH · UTC'}</Label>
    <Display size={38}>{dollars(window.remainingMicros, currency)}</Display>
    <Copy tone="muted">Remaining of {dollars(window.limitMicros, currency)} budget</Copy>
    <View accessibilityRole="progressbar" accessibilityLabel="Budget used" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }}
      style={[styles.track, { backgroundColor: colors.border }]}>
      <View style={{ backgroundColor: colors.accent, height: 4, width: `${progress}%` }} />
    </View>
    <View style={styles.metrics}>
      <Metric label="Requests" value={window.requests} />
      <Metric label="Input tokens" value={window.inputTokens} />
      <Metric label="Output tokens" value={window.outputTokens} />
    </View>
    {!!window.personalMicros && <Cost label="Personal key usage excluded from budget" value={dollars(window.personalMicros, currency)} />}
    {!simulated && <Cost label="Provider-confirmed" value={dollars(window.confirmedMicros, currency)} />}
    <Cost label={simulated ? 'Simulated estimate' : 'Estimated'} value={dollars(window.estimatedMicros, currency)} />
    {window.heldMicros > 0 && <Cost label="Held for unreported cost" value={dollars(window.heldMicros, currency)} />}
    {window.reservedMicros > 0 && <Cost label="Reserved for active requests" value={dollars(window.reservedMicros, currency)} />}
    {window.missingUsage > 0 && <Copy tone="muted">Some token counts were unavailable for {window.missingUsage} {window.missingUsage === 1 ? 'request' : 'requests'}.</Copy>}
  </View>;
}

function Metric({ label, value }: { label: string; value: number }) {
  return <View style={styles.metric}><Copy weight="bold">{value.toLocaleString('en-US')}</Copy><Copy tone="muted" style={{ fontSize: 11 }}>{label}</Copy></View>;
}

function Cost({ label, value }: { label: string; value: string }) {
  return <View style={styles.cost}><Copy tone="muted" style={{ flex: 1 }}>{label}</Copy><Copy weight="semibold">{value}</Copy></View>;
}

export function AiUsageScreen() {
  const { ai } = useJarvis();
  const usage = useAiResource(ai.usage);
  const metadata = useAiResource(ai.config);
  const error = usage.error || metadata.error;
  return <Screen full>
    <PageHeading title="AI usage" description="Requests, tokens, and budget for your account." back={<BackButton fallback="/settings" />} />
    <View style={styles.stack}>
      {metadata.data && <Tag>{metadata.data.mode === 'mock' ? 'Local simulation' : metadata.data.available ? 'Provider configured' : 'Provider unavailable'}</Tag>}
      {error && <>
        <Notice danger text={error} />
        <Button kind="outline" label="Retry loading usage" onPress={() => { usage.retry(); metadata.retry(); }} />
      </>}
      {usage.data ? <>
        {usage.data.simulated && <Notice text="These requests ran locally. Token counts are simulated and no provider billed them." />}
        {usage.data.windows.map(window => <UsagePeriod key={window.period} window={window} currency={usage.data!.currency} simulated={usage.data!.simulated} />)}
      </> : !usage.error && <LoadingView />}
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  period: { borderWidth: 1, borderRadius: 18, padding: 17, gap: 9 },
  track: { height: 4, overflow: 'hidden', borderRadius: 4, marginVertical: 4 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 5 },
  metric: { flex: 1, minWidth: 68 },
  cost: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
