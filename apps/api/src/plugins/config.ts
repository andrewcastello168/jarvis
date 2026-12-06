import { z } from 'zod';
import { endpointUrl } from '../discovery/urls';

const schema = z.object({
  JARVIS_LAPSE_MODE: z.enum(['disabled','mock','live']).default('disabled'),
  JARVIS_LAPSE_MOCK_WRITES: z.enum(['true','false']).default('false'),
  JARVIS_LAPSE_ISSUER: z.string().default(''),
  JARVIS_LAPSE_CLIENT_ID: z.string().default(''),
  JARVIS_LAPSE_CLIENT_SECRET: z.string().default(''),
  JARVIS_LAPSE_REDIRECT_URI: z.string().default(''),
  JARVIS_LAPSE_WEB_RETURN_URL: z.string().default(''),
  JARVIS_PLUGIN_KEY: z.string().regex(/^(?:[a-fA-F0-9]{64})?$/).default(''),
  JARVIS_PLUGIN_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(30).default(12),
});

export function readPluginConfig(env: NodeJS.ProcessEnv) {
  const value = schema.safeParse(env);
  if (!value.success) throw new Error('Invalid plugin environment: ' + value.error.issues.map(issue => issue.path.join('.')).join(', '));
  const data = value.data;
  const live = data.JARVIS_LAPSE_MODE === 'live' ? readLive(data) : null;
  return { live, mode: data.JARVIS_LAPSE_MODE, mockWrites: data.JARVIS_LAPSE_MOCK_WRITES === 'true',
    key: data.JARVIS_PLUGIN_KEY ? Buffer.from(data.JARVIS_PLUGIN_KEY, 'hex') : null, attempts: data.JARVIS_PLUGIN_REQUESTS_PER_MINUTE };
}

function readLive(data: z.output<typeof schema>) {
  const issuer = data.JARVIS_LAPSE_ISSUER;
  const clientId = data.JARVIS_LAPSE_CLIENT_ID;
  const secret = data.JARVIS_LAPSE_CLIENT_SECRET;
  const callback = data.JARVIS_LAPSE_REDIRECT_URI;
  const webReturn = data.JARVIS_LAPSE_WEB_RETURN_URL;
  try {
    if (endpointUrl(issuer).origin !== issuer || endpointUrl(callback).href !== callback ||
      new URL(callback).pathname !== '/oauth/lapse/callback' || new URL(callback).search ||
      webReturn && (endpointUrl(webReturn).href !== webReturn || new URL(webReturn).pathname !== '/integration/lapse' || new URL(webReturn).search) ||
      !/^[A-Za-z0-9_.-]{3,80}$/.test(clientId) || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !data.JARVIS_PLUGIN_KEY) throw new Error();
  } catch {
    throw new Error('Live Lapse requires an approved HTTPS issuer, client credentials, exact HTTPS callback URL and plugin encryption key.');
  }
  return { issuer, clientId, secret, callback, webReturn };
}
