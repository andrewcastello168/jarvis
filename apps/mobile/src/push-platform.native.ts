import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import type { PushAccount, PushRegistration } from './push-platform';

let installation: Promise<string> | undefined;
function installationId() {
  installation ??= (async () => {
    const key = 'jarvis.push.installation';
    const saved = await SecureStore.getItemAsync(key);
    if (saved) return saved;
    const id = randomUUID();
    await SecureStore.setItemAsync(key, id, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    return id;
  })().catch(error => { installation = undefined; throw error; });
  return installation;
}

async function sync({ client, owner, enabled }: PushAccount, prompt: boolean, nativeToken?: Notifications.DevicePushToken): Promise<PushRegistration> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return 'unsupported';
  if (!enabled) return 'not_requested';
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId ?? process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  if (!projectId) return 'unavailable';
  const status = await client.requestForUser<{ mode: 'disabled' | 'mock' | 'expo' }>(owner, '/notifications/delivery');
  if (status.mode === 'disabled') return 'unavailable';

  if (Platform.OS === 'android' && prompt) await Notifications.setNotificationChannelAsync('jarvis-updates', {
    name: 'JARVIS updates', importance: Notifications.AndroidImportance.DEFAULT,
  });
  let os = await Notifications.getPermissionsAsync();
  if (!os.granted && prompt && os.canAskAgain) os = await Notifications.requestPermissionsAsync();
  const id = await installationId();
  const permission = os.granted || os.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ? 'granted' :
    os.status === 'denied' ? 'denied' : 'undetermined';
  const token = permission === 'granted' ? (await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken: nativeToken })).data : undefined;
  await client.requestForUser(owner, '/devices', {
    method: 'POST', body: { installationId: id, platform: Platform.OS, permission, token },
  });
  return permission === 'granted' ? 'registered' : permission === 'denied' ? 'denied' : 'not_requested';
}

let pending: Promise<unknown> = Promise.resolve();
function serial(account: PushAccount, prompt: boolean, nativeToken?: Notifications.DevicePushToken) {
  const work = pending.then(() => sync(account, prompt, nativeToken));
  pending = work.catch(() => {});
  return work;
}

export function syncPush(account: PushAccount, prompt = false) {
  return serial(account, prompt);
}

export function listenForPushChanges(account: PushAccount) {
  if (!account.enabled) return () => {};
  const refresh = (token?: Notifications.DevicePushToken) => {
    void serial(account, false, token).catch(() => {});
  };
  const state = AppState.addEventListener('change', value => { if (value === 'active') refresh(); });
  const tokens = Notifications.addPushTokenListener(refresh);
  refresh();
  return () => { state.remove(); tokens.remove(); };
}

export function listenForPushTap(open: (id: string) => void) {
  const accept = (response: Notifications.NotificationResponse | null) => {
    const id = response?.notification.request.content.data?.notificationId;
    if (response?.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER &&
      typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
      open(id);
      Notifications.clearLastNotificationResponse();
    }
  };
  Notifications.setNotificationHandler({ handleNotification: async () => ({
    shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
  }) });
  accept(Notifications.getLastNotificationResponse());
  const listener = Notifications.addNotificationResponseReceivedListener(accept);
  return () => listener.remove();
}
