import { Parser } from 'htmlparser2';
import { z } from 'zod';
import type { SecureFeedHttp } from '../discovery/http.js';
import { canonicalLink, endpointUrl } from '../discovery/urls.js';

export interface WebSearchProvider {
  readonly kind: 'brave' | 'mock';
  search(query: string, signal: AbortSignal): Promise<string[]>;
}

export class MockWebSearch implements WebSearchProvider {
  readonly kind = 'mock';
  constructor(private readonly fixtures: Readonly<Record<string, string[]>> = {}) {}
  async search(query: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return (this.fixtures[query] ?? []).slice(0, 5);
  }
}

const braveResults = z.object({
  web: z.object({ results: z.array(z.object({ url: z.string() })).max(20) }).optional(),
});

export class BraveWebSearch implements WebSearchProvider {
  readonly kind = 'brave';
  constructor(private readonly key: string, private readonly transport: Pick<SecureFeedHttp, 'braveSearch'>) {}
  async search(query: string, signal: AbortSignal) {
    const data = braveResults.parse(await this.transport.braveSearch(query, this.key, signal));
    return data.web?.results.slice(0, 5).map(item => item.url) ?? [];
  }
}

export function advertisedFeeds(html: string, page: URL) {
  if (Buffer.byteLength(html) > 262144) return [];
  const urls = new Set<string>();
  const inertTags = new Set(['script', 'style', 'template', 'noscript', 'svg']);
  let inert = 0;
  let inHead = true;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (inertTags.has(name)) inert++;
      if (name === 'body') inHead = false;
      if (inert || !inHead || urls.size >= 4 || name !== 'link' || !attrs.rel?.toLowerCase().split(/\s+/).includes('alternate') ||
        !/^application\/(?:rss|atom)\+xml(?:;|$)/i.test(attrs.type ?? '') || !attrs.href) return;
      try {
        const url = endpointUrl(new URL(attrs.href, page).href);
        if (url.hostname === page.hostname) urls.add(url.href);
      } catch { /* Retain only safe advertised URLs. */ }
    },
    onclosetag(name) {
      if (inertTags.has(name)) inert = Math.max(0, inert - 1);
      if (name === 'head') inHead = false;
    },
  });
  parser.end(html);
  return [...urls];
}

export function searchCandidate(value: string) {
  try {
    const original = endpointUrl(value);
    const url = new URL(canonicalLink(original.href, original) ?? original.href);
    const direct = /(?:^|\/)(?:feed|rss|atom)(?:[./_-]|$)|\.(?:rss|atom|xml)$/i.test(url.pathname) ||
      url.searchParams.has('feed');
    return { url: direct ? url : new URL('/', url.origin), direct };
  } catch { return null; }
}
