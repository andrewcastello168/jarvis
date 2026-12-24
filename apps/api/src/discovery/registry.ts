import type { Knex } from 'knex';
import { z } from 'zod';
import { plainText, parseFeed } from './connectors.js';
import type { DiscoveryConfig } from './config.js';
import { abortable } from './http.js';
import { DiscoveryError, type FeedTransport, type Source } from './types.js';
import { endpointUrl, publicLink } from './urls.js';

export const intervalSeconds = z.number().int().min(60).max(86400);
export const sourceSpec = z.strictObject({
  endpoint: z.string().trim().min(1).max(2000), connector: z.enum(['rss', 'atom','jsonfeed']).optional(),
  name: z.string().trim().min(1).max(120).optional(), description: z.string().max(500).optional(),
  website: z.string().trim().min(1).max(2000).optional(),
  topics: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
  language: z.string().regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,4}$/i).max(35).optional(),
  intervalSeconds: intervalSeconds.default(3600),
  allowFullContent: z.boolean().default(false),
});
export type SourceSpec = z.output<typeof sourceSpec>;

export async function validateSource(config: DiscoveryConfig, transport: FeedTransport, spec: SourceSpec, stop?: AbortSignal) {
  const endpoint = endpointUrl(spec.endpoint);
  const website = spec.website ? publicLink(spec.website) : null;
  if (spec.website && !website) throw new DiscoveryError('URL_POLICY');
  const deadline = AbortSignal.timeout(config.timeoutMs);
  const signal = stop ? AbortSignal.any([stop, deadline]) : deadline;
  signal.throwIfAborted();
  const response = await abortable(transport.fetch(endpoint.href, {}, signal), signal);
  if (response.status !== 200) throw new DiscoveryError('HTTP_STATUS', response.status);
  const feed = parseFeed(response.body ?? '', response.url, false, spec.connector);
  signal.throwIfAborted();
  const name = plainText(spec.name ?? '', 120) || feed.name;
  if (!name) throw new Error('A source name is required.');
  const topics = [...new Set([...spec.topics.map(topic => plainText(topic, 60).toLowerCase()), ...feed.topics].filter(Boolean))].slice(0, 12);
  const normalized = endpointUrl(response.url.href);
  // Persist the validated final endpoint, so the poller does not repeat publisher redirects.
  return { feed, validators: { etag: response.etag, lastModified: response.lastModified }, record: {
    name, description: spec.description === undefined ? feed.description : plainText(spec.description, 500),
    endpoint_url: normalized.href, endpoint_host: normalized.hostname, website_url: website?.href ?? feed.websiteUrl,
    connector: feed.kind, external_id: feed.externalId, topics, language: spec.language?.toLowerCase() ?? feed.language,
    poll_interval_seconds: spec.intervalSeconds, allow_full_content: spec.allowFullContent,
  } };
}

export type ValidatedSource = Awaited<ReturnType<typeof validateSource>>;
export async function saveValidatedSource(db: Knex, value: ValidatedSource, origin: 'operator' | 'automatic' = 'operator') {
  const row = origin === 'automatic' ? { ...value.record, allow_full_content: false, discovery_origin: origin } : value.record;
  const [source] = await db<Source>('jarvis_sources').insert(row).onConflict('endpoint_url').ignore().returning('*');
  return source;
}

export async function registerSource(db: Knex, config: DiscoveryConfig, transport: FeedTransport, spec: SourceSpec, stop?: AbortSignal) {
  const endpoint = endpointUrl(spec.endpoint);
  if (await db('jarvis_sources').where({ endpoint_url: endpoint.href }).first('id')) throw new Error('This endpoint is already registered.');
  const source = await saveValidatedSource(db, await validateSource(config, transport, spec, stop));
  if (!source) throw new Error('This endpoint is already registered.');
  return source;
}

export function publicSource(source: Source) {
  const state = source.status === 'disabled' ? 'disabled'
    : source.consecutive_failures > 0 ? 'delayed'
    : source.last_successful_poll_at ? 'available' : 'pending';
  return {
    id: source.id, name: source.name, description: source.description, website: source.website_url,
    topics: source.topics, language: source.language, state, updatedAt: source.last_successful_poll_at,
  };
}
