export type ConnectorKind = 'rss' | 'atom' | 'jsonfeed';
export type ImageMetadata = { url: string; width?: number; height?: number };
export type Article = {
  externalId: string | null; canonicalUrl: string; title: string; excerpt: string; content: string | null;
  author: string | null; image: ImageMetadata | null; topics: string[]; language: string | null; publishedAt: Date | null;
};
export type ParsedFeed = {
  kind: ConnectorKind; externalId: string | null; name: string; description: string; websiteUrl: string | null;
  topics: string[]; language: string | null; items: Article[]; fetchedItems: number;
};
export interface SourceConnector {
  readonly kind: ConnectorKind;
  parse(xml: string, endpoint: URL, allowFullContent: boolean): ParsedFeed;
}
export type Source = {
  id: string; name: string; description: string; endpoint_url: string; endpoint_host: string; website_url: string | null;
  connector: ConnectorKind; external_id: string | null; topics: string[]; language: string | null; poll_interval_seconds: number; allow_full_content: boolean;
  next_poll_at: Date; last_poll_at: Date | null; last_successful_poll_at: Date | null; consecutive_failures: number;
  host_retry_until: Date | null; updated_at: Date; http_etag: string | null; http_last_modified: string | null; lease_owner: string | null;
  lease_token: string | null; lease_expires_at: Date | null; status: 'active' | 'disabled';
};
export type ArticleRow = {
  id: string; source_id: string; external_id: string | null; canonical_url: string;
  title: string; excerpt: string; content: string | null; author: string | null; image: ImageMetadata | null;
  fingerprint: string | null; attribution_ids: string[]; identity_keys: string[]; topics: string[]; language: string | null;
  published_at: Date | null; fetched_at: Date; updated_at: Date;
};
export type PollLog = {
  id: string; source_id: string; attempt_id: string;
  outcome: 'running' | 'success' | 'not_modified' | 'failed' | 'lease_expired' | 'cancelled';
  http_status: number | null; fetched_items: number; new_articles: number; duplicates: number; skipped_items: number;
  duration_ms: number; error_code: string | null; error_message: string | null; started_at: Date; completed_at: Date | null;
};

const messages = {
  URL_POLICY: 'The feed URL is outside the outbound policy.',
  DNS_POLICY: 'The feed host did not resolve exclusively to public addresses.',
  CONNECT_FAILED: 'Could not establish a verified connection to the feed.',
  REDIRECT_POLICY: 'The feed returned an unsupported redirect.',
  TIMEOUT: 'The feed request exceeded its deadline.',
  HTTP_STATUS: 'The feed returned an unsuccessful HTTP status.',
  RESPONSE_SIZE: 'The feed exceeded the response size limit.',
  RESPONSE_ENCODING: 'The feed used an unsupported response encoding.',
  XML_INVALID: 'The feed XML is malformed or unsupported.',
  XML_POLICY: 'The feed XML exceeded parser safety limits.',
  CONNECTOR_MISMATCH: 'The feed did not match the configured connector.',
  CONFLICTING_IDENTITY: 'The item identifiers refer to different articles.',
  STORAGE: 'The polling result could not be stored.',
  LEASE_EXPIRED: 'The worker lease expired.',
  CANCELLED: 'Polling stopped before completion.',
} as const;
export type ErrorCode = keyof typeof messages;
export class DiscoveryError extends Error {
  constructor(readonly code: ErrorCode, readonly httpStatus?: number, readonly retryAfterMs?: number) {
    super(messages[code]);
  }
}

export type FetchOptions = { etag?: string | null; lastModified?: string | null };
export type FeedResponse = {
  url: URL; status: 200 | 304; body: string | null; etag: string | null; lastModified: string | null;
};
export interface FeedTransport {
  fetch(url: string, options: FetchOptions, signal: AbortSignal): Promise<FeedResponse>;
}

export const maxItemsPerFeed = 200;
