import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Clock3, Shield, Check, ArrowLeft } from '../icons';
import { AppState, Linking, View } from 'react-native';
import { pluginScopeTitle } from "../plugin";
import type { CatalogPlugin, PluginDetails, PluginScope } from '../plugin';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Display, LoadingView, Notice, Row, Screen, Group, ListLink, Sheet } from '../ui';
import { useAiResource } from './ai';
import { DataError } from './discovery';
import { Toggle } from './profile-fields';

export function usePluginCatalog() {
  const { client } = useJarvis();
  return useAiResource(useCallback(() => client.request<CatalogPlugin[]>('/plugins'), [client]));
}

export function Plugins() {
  const router = useRouter();
  const catalog = usePluginCatalog();
  return (
    <Screen full>
      <BackButton fallback="/settings" />
      <Display>Connected apps</Display>
      {catalog.error && <DataError message={catalog.error} retry={catalog.retry} />}
      {!catalog.data && !catalog.error && <LoadingView />}
      <Group>
        {catalog.data?.map((item) => (
          <ListLink
            last
            key={item.slug}
            icon={Clock3}
            title={item.name}
            value={item.connected ? 'Connected' : undefined}
            onPress={() => router.push({ pathname: '/integration/[id]', params: { id: item.slug } })}
          />
        ))}
      </Group>
    </Screen>
  );
}

export function Integration() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { client, online, colors,account } = useJarvis();
  const [stage, setStage] = useState<'home' | 'permissions' | 'link' | 'waiting' | 'disconnect'>('home');
  const [requested,setRequested]=useState<PluginScope[]>([]);
  const flow = useAction();
  const {
    data: item,
    retry,
    error,
  } = useAiResource(useCallback(() => client.request<PluginDetails>('/plugins/lapse'), [client]));
  const waiting = stage === 'waiting';
  const connected = !!item?.connected;
  useEffect(() => {
    if (!waiting) return;
    if (connected) {
      setStage('home');
      return;
    }
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') retry();
    });
    const focus = () => retry();
    if (typeof window !== 'undefined') window.addEventListener?.('focus', focus);
    return () => {
      listener.remove();
      if (typeof window !== 'undefined') window.removeEventListener?.('focus', focus);
    };
  }, [waiting, retry, connected]);
  const busy = !online || flow.busy;
  const connect = () =>
    flow.run(async () => {
      const result = await client.request<{ authorizationUrl: string }>('/plugins/lapse/connect', {
        method: 'POST',
        body: { mode: 'live', scopes:requested },
      });
      if (!result.authorizationUrl?.startsWith('https://')) throw Error('Lapse authorization unavailable.');
      await Linking.openURL(result.authorizationUrl);
      setStage('waiting');
      retry();
    });
  const granted = (scope: PluginScope) => !!item?.permissions.some((p) => p.scope === scope && p.granted);
  const permission = (scope: PluginScope, label: string) => (
    <Toggle
      label={label}
      value={granted(scope)}
      onChange={(value) =>
        !busy &&
        flow.run(async () => {
          await client.request('/plugins/lapse/permissions/' + encodeURIComponent(scope), {
            method: 'PATCH',
            body: { granted: value },
          });
          retry();
        })
      }
    />
  );
  const disconnect = () =>
    flow.run(async () => {
      try {
        await client.request('/plugins/lapse/connection', { method: 'DELETE' });
      } finally {
        setStage('home');
        retry();
      }
    });
  const viewItems = () =>
    flow.run(async () => {
      const activity = await client.request<{ id: string; code?: string }>('/plugins/lapse/actions', {
        method: 'POST',
        body: {
          requestId: randomUUID(),
          tool: 'lapse.items.list',
          args: item?.mode==='live'?{includeEvents:true}:{},
        },
      });
      if (activity.code === 'PLUGIN_CONNECTION') retry();
      router.push({ pathname: '/plugin-action/[id]', params: { id: activity.id } });
    });
  if (id !== 'lapse') return <Plugins />;
  const canLink = item?.mode === 'live' && !connected;
  return (
    <Screen
      full
      footer={
        canLink ? (
          <View style={{ gap: 6 }}>
            <Button
              disabled={busy}
              label={
                stage === 'link'
                  ? 'Allow access'
                  : waiting
                    ? 'Check connection'
                    : item.reconnect
                      ? 'Reconnect Lapse'
                      : 'Connect Lapse'
              }
              onPress={stage === 'link' ? connect : waiting ? retry : () => setStage('link')}
            />
            {stage !== 'home' && <Button kind="quiet" label="Cancel" onPress={() => setStage('home')} />}
          </View>
        ) : undefined
      }
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <BackButton fallback={account?.profile.onboardedAt?"/settings":"/onboarding"} />
        <Copy weight="bold" style={{ fontSize: 18 }}>
          Connected apps
        </Copy>
        <View style={{ width: 44 }} />
      </View>
      <View style={{ marginTop: 32, gap: 16 }}>
        <View
          style={{
            width: 62,
            height: 62,
            backgroundColor: colors.accentWash,
            borderRadius: 20,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Clock3 color={colors.accent} size={32} strokeWidth={1.4} />
        </View>
        <Display>Lapse</Display>
        {!!flow.error && <Notice danger text={flow.error} />}
        {error ? (
          <DataError message="We couldn’t reach JARVIS. Check your connection and try again." retry={retry} />
        ) : !item ? (
          <LoadingView />
        ) : item.mode === 'unavailable' ? (
          <>
            <View style={{ gap: 8 }}>
              <Copy weight="bold" style={{ fontSize: 18, lineHeight: 26 }}>
                {item.unavailableReason === 'disabled' ? 'Lapse is turned off' : 'Setup required'}
              </Copy>
              <Copy tone="muted">
                {item.unavailableReason === 'disabled'
                  ? 'Ask the workspace owner to enable Lapse in Admin → Integrations.'
                  : 'Your workspace owner needs to configure Lapse in Admin → Integrations before you can link your account.'}
              </Copy>
            </View>
            <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 20, gap: 8 }}>
              <Copy weight="bold">You choose what to share</Copy>
              <Copy tone="muted">After setup, sign in to Lapse and review access to your reminders and renewals.</Copy>
            </View>
            <Button label="Check setup" kind="outline" disabled={!online} onPress={retry} />
            <Button
              label={account?.profile.onboardedAt?"Back to Settings":"Back to onboarding"}
              icon={ArrowLeft}
              kind="quiet"
              onPress={() => router.replace(account?.profile.onboardedAt?'/settings':'/onboarding')}
            />
          </>
        ) : connected ? (
          <>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Check color={colors.success} size={18} />
              <Copy style={{ color: colors.success }}>{item.mode === 'mock' ? 'Test connection' : 'Connected'}</Copy>
            </View>
            <Copy tone="muted">
              {granted('items:read')
                ? 'Check reminders, events and expiry dates.'
                : 'Read access is paused.'}
            </Copy>
            {stage === 'permissions' ? (
              <>
                <Group title="Account access">
                  {permission('items:read', 'Read reminders and expiration dates')}
                  {item.permissions.filter(p=>p.available && p.scope!=='briefing:read' && p.scope!=='items:read').map(p=>
                    <View key={p.scope}>{permission(p.scope,pluginScopeTitle[p.scope])}</View>)}
                </Group>
                <Copy tone="muted">To request additional permissions, disconnect and authorize again. Disconnect to revoke the Lapse grant.</Copy>
                <Button label="Done" onPress={() => setStage('home')} />
              </>
            ) : (
              <>
                <Group>
                  {granted('items:read') && permission('briefing:read', 'Include in daily briefing')}
                  <ListLink last icon={Shield} title="Manage permissions" onPress={() => setStage('permissions')} />
                </Group>
                {account?.profile.onboardedAt && granted('items:read') && (
                  <Button disabled={busy} label={item.mode==='live'?'View items':'View expirations'} kind="outline" onPress={viewItems} />
                )}
                {account?.profile.onboardedAt && granted('items:read') && (
                  <Button label="Ask Assistant"  kind="quiet" onPress={() => router.push('/assistant')} />
                )}
                {account?.profile.onboardedAt && item.mode==='live' && granted('items:create') && <Button label="New reminder or expiration" onPress={()=>router.push('/lapse-editor')}/>}
                {account?.profile.onboardedAt && item.pending.map(p=><Button key={p.id} label="Review pending change" kind="outline"
                  onPress={()=>router.push({pathname:'/plugin-action/[id]',params:{id:p.id}})}/>)}
                <Button label="Disconnect Lapse"  kind="danger" onPress={() => setStage('disconnect')} />
              </>
            )}
          </>
        ) : (
          <>
            <Copy weight={stage === 'link' ? 'bold' : 'regular'} style={{ fontSize: 17, lineHeight: 25 }}>
              {stage === 'link'
                ? 'Choose what JARVIS can do in Lapse.'
                : waiting
                  ? 'Finish signing in and approving access in Lapse.'
                  : 'Keep track of upcoming expirations and renewals in your daily briefing.'}
            </Copy>
            {item.reconnect && <Notice text="Your previous authorization needs to be renewed." />}
            <View style={{ marginTop: 24 }}>
              <Row icon={CalendarDays} title="Expiration dates" subtitle="See which items need your attention." />
              <Row icon={Shield} title="Read access" subtitle="Writes are optional. Each change needs your confirmation." />
              {stage==='link' && (['items:create','items:update','items:delete'] as PluginScope[]).map(scope=>
                <Toggle key={scope} label={scope==='items:update'?'Edit, reschedule and renew':pluginScopeTitle[scope]} value={requested.includes(scope)}
                onChange={on=>setRequested(old=>on?[...old,scope]:old.filter(s=>s!==scope))}/>)}
            </View>
            {item.reconnect && <Button kind="quiet" label="Remove old connection" onPress={disconnect} />}
            {item.mode === 'mock' && <Notice text="Isolated test environment. Account linking is off." />}
          </>
        )}
      </View>
      {stage === 'disconnect' && (
        <Sheet title="Disconnect Lapse?" close={() => setStage('home')}>
          <Copy tone="muted">
            JARVIS will stop checking your renewals. Your subscriptions and reminders will stay in Lapse.
          </Copy>
          {!!flow.error && <Notice danger text={flow.error} />}
          <Button kind="danger" label="Disconnect" onPress={disconnect} disabled={busy} />
        </Sheet>
      )}
    </Screen>
  );
}
