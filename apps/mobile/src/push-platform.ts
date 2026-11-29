import type { SessionClient } from './session';

export type PushRegistration = 'unsupported' | 'unavailable' | 'registered' | 'denied' | 'not_requested';
export type PushAccount = { client: SessionClient; owner: string; enabled: boolean };

export function syncPush(_account: PushAccount, _prompt = false): Promise<PushRegistration> {
  return Promise.resolve('unsupported');
}
export function listenForPushChanges(_account: PushAccount) { return () => {}; }
export function listenForPushTap(_open: (id: string) => void) { return () => {}; }
