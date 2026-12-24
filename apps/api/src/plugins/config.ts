import { endpointUrl } from '../discovery/urls.js';
import { z } from 'zod';

const schema = z.object({
  JARVIS_LAPSE_ORIGIN: z.string().optional(),
  JARVIS_LAPSE_REDIRECT_URI: z.string().optional(),
  JARVIS_LAPSE_CLIENT_ID: z.string().max(160).optional(),
  JARVIS_LAPSE_CLIENT_SECRET: z.string().max(4096).optional(),
  JARVIS_LAPSE_MODE: z.enum(['disabled','mock','live']).default('disabled'),
  JARVIS_LAPSE_MOCK_WRITES: z.enum(['true','false']).default('false'),
  JARVIS_PLUGIN_KEY: z.string().regex(/^(?:[a-fA-F0-9]{64})?$/).default(''),
  JARVIS_PLUGIN_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(30).default(12),
});

export function readPluginConfig(env: NodeJS.ProcessEnv) {
  const value = schema.safeParse(env);
  if (!value.success) throw new Error('Invalid plugin environment: ' + value.error.issues.map(issue => issue.path.join('.')).join(', '));
  const data = value.data;
  const { JARVIS_LAPSE_ORIGIN: origin, JARVIS_LAPSE_REDIRECT_URI: redirect,
    JARVIS_LAPSE_CLIENT_ID: client, JARVIS_LAPSE_CLIENT_SECRET: secret } = data;
  const oauth = data.JARVIS_LAPSE_MODE === 'live' && origin && redirect && client && secret && data.JARVIS_PLUGIN_KEY
    ? { origin, redirect, client, secret } : null;
  if (oauth && (endpointUrl(oauth.origin).origin !== oauth.origin ||
      endpointUrl(oauth.redirect).origin + '/plugins/lapse/callback' !== oauth.redirect))
    throw new Error('Invalid Lapse issuer or callback');
  return { oauth, mode: data.JARVIS_LAPSE_MODE, mockWrites: data.JARVIS_LAPSE_MODE === 'mock' && data.JARVIS_LAPSE_MOCK_WRITES === 'true',
    key: data.JARVIS_PLUGIN_KEY ? Buffer.from(data.JARVIS_PLUGIN_KEY, 'hex') : null, attempts: data.JARVIS_PLUGIN_REQUESTS_PER_MINUTE };
}
