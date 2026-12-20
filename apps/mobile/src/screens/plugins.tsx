import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CircleAlert, Clock3, LockKeyhole, Puzzle } from '../icons';
import { AppState, Linking, Pressable, StyleSheet, View } from 'react-native';
import { integrations } from '../data';
import { type CatalogPlugin, type PluginActivity, type PluginDetails, type PluginScope, pluginScopeTitle } from '../plugin';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { BackButton, Button, Copy, Display, Field, LoadingView, Notice, Option, PageHeading, Row, Screen, SectionHeading, StateView, Tag, useTactile } from '../ui';
import { useAiResource } from './ai';
import { DataError, type Page } from './discovery';

type Audit = { id: string; tool: string; outcome: string; scope: PluginScope | null; at: string; mode: string; actionId: string | null };
const status = (item: CatalogPlugin) => item.mode === 'mock' ? item.connected ? 'Mock connected' : 'Mock available' :
  item.mode === 'unavailable' ? 'Connection unavailable' : item.connected ? 'Connected' : item.reconnect ? 'Reconnect required' : 'Available';

export function usePluginCatalog() {
  const { client } = useJarvis();
  return useAiResource(useCallback(() => client.request<CatalogPlugin[]>('/plugins'), [client]));
}

export function Plugins() {
  const router = useRouter();
  const tactile = useTactile();
  const catalog = usePluginCatalog();
  const open = (id: string) => router.push({ pathname: '/integration/[id]', params: { id } });

  return <Screen full>
    <PageHeading title="Integrations" description="You decide which apps can share information with JARVIS." back={<BackButton fallback="/settings" />} />
    {catalog.error && <DataError message={catalog.error} retry={catalog.retry} />}
    {!catalog.data && !catalog.error && <LoadingView />}
    {catalog.data?.map(item => <Pressable key={item.slug} accessibilityRole="link" accessibilityLabel={`View ${item.name} integration`}
      onPress={() => { tactile(); open(item.slug); }}
      style={({ pressed }) => [styles.feature, { opacity: pressed ? 0.83 : 1 }]}>
      <View style={styles.featureTop}>
        <View style={styles.featureMark}><Clock3 size={31} color="#A4ADFF" strokeWidth={1.5} /></View>
        <ArrowUpRight size={20} color="#A4ADFF" strokeWidth={1.6} />
      </View>
      <Display size={41} style={{ color: '#EEF2F8' }}>{item.name}</Display>
      <Copy style={{ color: '#CCD4E6' }}>{item.description}</Copy>
      <Copy weight="bold" style={{ color: '#A4ADFF', fontSize: 12 }}>{status(item)}</Copy>
    </Pressable>)}
  </Screen>;
}

export function Integration() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (id === 'lapse') return <LapseDetail />;
  const item = integrations.find(entry => entry.id === id);
  return <Screen full>
    <PageHeading title={item?.name ?? 'Integration unavailable'} description={item?.description} back={<BackButton fallback="/plugins" />} />
    {item ? <Tag>Planned integration</Tag> :
      <StateView icon={CircleAlert} title="Integration unavailable" description="Choose an available integration in Plugins." />}
  </Screen>;
}

function LapseDetail() {
  const router = useRouter();
  const { client, online, prefs } = useJarvis();
  const [confirm, setConfirm] = useState(false);
  const [offset, setOffset] = useState(0);
  const [writing, setWriting] = useState(false);
  const flow = useAction();
  const detail = useAiResource(useCallback(() => client.request<PluginDetails>('/plugins/lapse'), [client]));
  const history = useAiResource(useCallback(() => client.request<Page<Audit>>(`/plugins/lapse/audit?offset=${offset}`), [client, offset]));
  const item = detail.data;
  const refresh = detail.retry;
  const [linking, setLinking] = useState(false);
  useEffect(() => {
    if (!linking || item?.connected) return;
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => listener.remove();
  }, [linking, item?.connected, refresh]);
  const perform = (task: () => Promise<unknown>) => flow.run(async () => {
    await task();
    setConfirm(false);
    setOffset(0);
    detail.retry();
    history.retry();
  });
  const canRead = item?.permissions.some(permission => permission.scope === 'items:read' && permission.granted);

  return <Screen full>
    <PageHeading title="Lapse" description="Expiration dates and renewal status." back={<BackButton fallback="/plugins" />} />
    <View style={styles.details}>
      {detail.error && <DataError message={detail.error} retry={detail.retry} />}
      {!item && !detail.error && <LoadingView />}
      {!!flow.error && <Notice danger text={flow.error} />}
      {!online && <Notice text="You’re offline. Connect to manage this integration." />}
      {item && <>
        <Tag>{status(item)}</Tag>
        {item.mode === 'unavailable' ? <Notice text="Lapse account linking isn’t available on this server. Your subscriptions and reminders stay in Lapse." /> :
          item.mode === 'mock' ? <Notice icon={Puzzle} text="Mock Lapse uses sample items. Real account linking is unavailable." /> :
          <Copy tone="muted">JARVIS can read expiration dates. Manage items and reminders in Lapse.</Copy>}
        {item.mode === 'live' && !item.connected && <>
          <Button label={item.reconnect || linking ? 'Reconnect Lapse' : 'Connect Lapse'} disabled={!online || flow.busy}
            onPress={() => flow.run(async () => {
              const result = await client.request<{authorizationUrl?: string}>('/plugins/lapse/connect', {method:'POST',body:{mode:'live'}});
              if (result.authorizationUrl) {
                setLinking(true);
                await Linking.openURL(result.authorizationUrl);
              }
              detail.retry();
            })} />
          {linking && <Button label="Check connection" kind="outline" onPress={detail.retry} />}
        </>}
        {item.reconnect && !item.connected && <Button label="Remove old connection" kind="quiet"
          onPress={() => perform(() => client.request('/plugins/lapse/connection', {method:'DELETE'}))} />}
        {item.mode === 'mock' && !item.connected && <Button label="Connect mock Lapse" disabled={flow.busy || !online}
          onPress={() => perform(() => client.request('/plugins/lapse/connect', { method: 'POST', body: { mode: 'mock' } }))} />}
        {item.connected && <>
          <SectionHeading title="Permissions" />
          {item.permissions.filter(permission => item.mode === 'mock' || permission.scope === 'briefing:read').map(permission => permission.available ?
            (permission.scope === 'briefing:read' && !canRead && !permission.granted ?
              <Row key={permission.scope} icon={LockKeyhole} title={pluginScopeTitle[permission.scope]} subtitle="Requires read permission" /> :
              <Option key={permission.scope} label={pluginScopeTitle[permission.scope]} selected={permission.granted}
                onPress={() => { if (online) perform(() => client.request(`/plugins/lapse/permissions/${encodeURIComponent(permission.scope)}`,
                  { method: 'PATCH', body: { granted: !permission.granted } })); }} />) :
            <Row key={permission.scope} icon={LockKeyhole} title={pluginScopeTitle[permission.scope]} subtitle="Unavailable on this server" />)}
          {item.mode === 'mock' && <Copy tone="muted">Each mock change needs a separate confirmation.</Copy>}
          {canRead && <>
            <Copy tone="muted">Try asking “Which Lapse items expire next month?”</Copy>
            <Button label="Ask Assistant" kind="outline" onPress={() => router.push('/assistant')} />
          </>}
          {item.permissions.some(permission => permission.scope === 'items:create' && permission.granted) &&
            (writing ? <CreateItem categories={item.categories} disabled={!online || flow.busy} cancel={() => setWriting(false)}
              submit={args => perform(async () => {
                const row = await client.request<PluginActivity>('/plugins/lapse/actions', { method: 'POST',
                  body: { requestId: randomUUID(), tool: 'lapse.items.create', args: { ...args, expiryType: 'ONCE' } } });
                setWriting(false);
                router.push({ pathname: '/plugin-action/[id]', params: { id: row.id } });
              })} /> : <Button label="Create a mock item" kind="outline" disabled={!online || flow.busy} onPress={() => setWriting(true)} />)}
          {!!item.pending.length && <>
            <SectionHeading title="Pending actions" />
            {item.pending.map(row => <Row key={row.id} icon={Clock3} title={item.tools.find(tool => tool.tool === row.tool)?.label ?? 'Lapse action'}
              subtitle="Needs confirmation" onPress={() => router.push({ pathname: '/plugin-action/[id]', params: { id: row.id } })} />)}
          </>}
          {confirm && <Notice text="Disconnecting stops future reads and removes Lapse details from past briefings. Records stay in Lapse." />}
          <Button label={confirm ? 'Confirm disconnect' : 'Disconnect'} kind="quiet" disabled={!online || flow.busy}
            onPress={() => !confirm ? setConfirm(true) : perform(() => client.request('/plugins/lapse/connection', { method: 'DELETE' }))} />
          {confirm && <Button label="Keep connection" kind="outline" onPress={() => setConfirm(false)} />}
        </>}
        <SectionHeading title="Activity" />
        {history.error ? <DataError message={history.error} retry={history.retry} /> : !history.data ? <LoadingView /> :
          history.data.items.length ? <>
            {history.data.items.map(row => <Row key={row.id} title={item.tools.find(tool => tool.tool === row.tool)?.label ??
              (row.scope ? pluginScopeTitle[row.scope] : 'Connection')} subtitle={`${row.mode === 'mock' ? 'Mock · ' : ''}${row.outcome.replaceAll('_', ' ')} · ${new Intl.DateTimeFormat(undefined, {
                month: 'short', day: 'numeric', timeZone: prefs.profile.timezone,
              }).format(new Date(row.at))}`}
              onPress={row.actionId ? () => router.push({ pathname: '/plugin-action/[id]', params: { id: row.actionId! } }) : undefined} />)}
            {!!offset && <Button label="Newer activity" kind="quiet" onPress={() => setOffset(offset - 20)} />}
            {history.data.hasMore && <Button label="Older activity" kind="quiet" onPress={() => setOffset(offset + 20)} />}
          </> : <Copy tone="muted">No activity yet.</Copy>}
      </>}
    </View>
  </Screen>;
}

function CreateItem({ categories, disabled, cancel, submit }: {
  categories: PluginDetails['categories']; disabled: boolean; cancel: () => void;
  submit: (args: { itemName: string; expiryDate: string; mcId: number }) => void;
}) {
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<number>();
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
  return <View style={styles.details}>
    <SectionHeading title="New mock expiration" />
    <Field label="Item name" value={name} onChangeText={setName} maxLength={100} />
    <Field label="Expiry date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" maxLength={10} />
    <Copy tone="muted">Choose a category.</Copy>
    <View style={styles.choices}>{categories.map(item => <Option key={item.id} label={item.name}
      selected={category === item.id} onPress={() => setCategory(item.id)} />)}</View>
    <Button label="Review new item" disabled={disabled || !name.trim() || !valid || !category}
      onPress={() => { if (category) submit({ itemName: name.trim(), expiryDate: date, mcId: category }); }} />
    <Button label="Close form" kind="quiet" onPress={cancel} />
  </View>;
}

const styles = StyleSheet.create({
  feature: { marginTop: space.sm, borderWidth: 1, borderColor: '#344363', borderRadius: 23, padding: space.lg, gap: space.sm, backgroundColor: '#192338' },
  featureTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  featureMark: { width: 58, height: 58, borderRadius: 17, backgroundColor: '#253557', alignItems: 'center', justifyContent: 'center' },
  details: { gap: space.md },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
