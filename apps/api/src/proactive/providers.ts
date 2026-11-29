import { z } from 'zod';

export type PushMessage = { to: string; title: string; body: string; notificationId: string; ttl: number };
export type DeliveryError = 'DEVICE_NOT_REGISTERED' | 'RATE_LIMIT' | 'PAYLOAD_REJECTED' | 'CREDENTIALS' | 'PROVIDER_ERROR';
export type Ticket = { state: 'submitted'; id: string } | { state: 'failed'; error: DeliveryError } | { state: 'ambiguous' };
export type Receipt = { state: 'accepted' } | { state: 'failed'; error: DeliveryError };
export interface NotificationDeliveryProvider {
  readonly mode: 'disabled' | 'mock' | 'expo';
  send(message: PushMessage, requestId: string, signal: AbortSignal): Promise<Ticket>;
  receipts(ids: string[], signal: AbortSignal): Promise<Map<string, Receipt>>;
}

export class DisabledDelivery implements NotificationDeliveryProvider {
  readonly mode = 'disabled';
  async send(): Promise<Ticket> { return { state: 'failed', error: 'PROVIDER_ERROR' }; }
  async receipts() { return new Map<string, Receipt>(); }
}

export class MockDelivery implements NotificationDeliveryProvider {
  readonly mode = 'mock';
  async send(_message: PushMessage, requestId: string, signal: AbortSignal): Promise<Ticket> {
    signal.throwIfAborted();
    return { state: 'submitted', id: 'mock-' + requestId };
  }
  async receipts(ids: string[], signal: AbortSignal) {
    signal.throwIfAborted();
    return new Map<string, Receipt>(ids.filter(id => id.startsWith('mock-')).map(id => [id, { state: 'accepted' }]));
  }
}

const item = z.object({ status: z.enum(['ok', 'error']), id: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/).optional(),
  details: z.object({ error: z.string().optional() }).optional() });
const decodeError = (providerCode?: string): DeliveryError => {
  if (providerCode === 'DeviceNotRegistered') return 'DEVICE_NOT_REGISTERED';
  if (providerCode === 'MessageRateExceeded') return 'RATE_LIMIT';
  if (providerCode === 'MessageTooBig') return 'PAYLOAD_REJECTED';
  if (providerCode === 'MismatchSenderId' || providerCode === 'InvalidCredentials') return 'CREDENTIALS';
  return 'PROVIDER_ERROR';
};

export class ExpoDelivery implements NotificationDeliveryProvider {
  readonly mode = 'expo';
  constructor(private readonly token: string, private readonly http: typeof fetch = fetch) {}

  private post(path: 'send' | 'getReceipts', body: unknown, signal: AbortSignal) {
    return this.http('https://exp.host/--/api/v2/push/' + path, {
      method: 'POST', redirect: 'error', signal, body: JSON.stringify(body),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}) },
    });
  }

  private async json(response: Response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty Expo response');
    const chunks: Buffer[] = [];
    let count = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        count += value.byteLength;
        if (count > 65_536) throw new Error('Oversized Expo response');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }

  async send(message: PushMessage, _requestId: string, signal: AbortSignal): Promise<Ticket> {
    try {
      const response = await this.post('send', [{ to: message.to, title: message.title, body: message.body,
        ttl: message.ttl, channelId: 'jarvis-updates', priority: 'normal', data: { notificationId: message.notificationId } }], signal);
      if (response.status === 429 || [400, 401, 403, 413].includes(response.status)) {
        await response.body?.cancel();
        return { state: 'failed', error: response.status === 429 ? 'RATE_LIMIT' : response.status === 401 || response.status === 403 ? 'CREDENTIALS' : 'PAYLOAD_REJECTED' };
      }
      if (!response.ok) { await response.body?.cancel(); return { state: 'ambiguous' }; }
      const result = z.object({ data: z.array(item).length(1) }).safeParse(await this.json(response));
      if (!result.success) return { state: 'ambiguous' };
      const ticket = result.data.data[0];
      if (ticket.status === 'ok' && ticket.id) return { state: 'submitted', id: ticket.id };
      return ticket.status === 'error' ? { state: 'failed', error: decodeError(ticket.details?.error) } : { state: 'ambiguous' };
    } catch { return { state: 'ambiguous' }; }
  }

  async receipts(ids: string[], signal: AbortSignal): Promise<Map<string, Receipt>> {
    const response = await this.post('getReceipts', { ids }, signal);
    if (!response.ok) { await response.body?.cancel(); return new Map(); }
    const result = z.object({ data: z.record(z.string(), item) }).parse(await this.json(response));
    const output = new Map<string, Receipt>();
    for (const id of ids) {
      const value = result.data[id];
      if (value) output.set(id, value.status === 'ok' ? { state: 'accepted' } : { state: 'failed', error: decodeError(value.details?.error) });
    }
    return output;
  }
}
