import { Readable } from 'node:stream';
import { lookup } from 'node:dns/promises';
import type { IncomingHttpHeaders } from 'node:http';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import ipaddr from 'ipaddr.js';
import { DiscoveryError, type FeedResponse, type FeedTransport, type FetchOptions } from './types.js';
import { endpointUrl, isPublicAddress } from './urls.js';

type ResolvedAddress = { address: string; family: number };
type RawResponse = { status: number; headers: IncomingHttpHeaders; body: Buffer | null };
type Resolve = (hostname: string) => Promise<ResolvedAddress[]>;
type RequestPinned = (
  url: URL,
  ip: ResolvedAddress,
  headers: Record<string, string>,
  maxBytes: number,
  signal: AbortSignal,
  form?: string,
  method?: 'POST'|'PATCH'|'DELETE',
) => Promise<RawResponse>;
const resolveHost: Resolve = (hostname) => lookup(hostname, { all: true, order: 'verbatim' });
const redirects = new Set([301, 302, 303, 307, 308]);

// A cancelled system DNS lookup can finish in the background. It can never open a connection.
export function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function safeEtag(value: string | undefined | null) {
  return value && /^(?:W\/)?"[\x21\x23-\x7e]{0,240}"$/.test(value) ? value : null;
}

export function safeModified(value: string | undefined | null) {
  if (!value || value.length > 60 || !/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value))
    return null;
  const date = new Date(value);
  return Number.isNaN(+date) ? null : date.toUTCString();
}

export function retryAfter(value: string | undefined, now = Date.now()) {
  if (!value || value.length > 60) return undefined;
  if (/^\d{1,10}$/.test(value)) return Math.min(Number(value) * 1000, 86_400_000);
  const date = safeModified(value);
  return date ? Math.min(86_400_000, Math.max(0, Date.parse(date) - now)) : undefined;
}

export async function readBody(
  chunks: AsyncIterable<Buffer | Uint8Array>,
  headers: IncomingHttpHeaders,
  maxBytes: number,
) {
  if (headers['content-encoding'] && headers['content-encoding'].toLowerCase().trim() !== 'identity') {
    // We do not decompress remote responses. This bounds both transport and parser input.
    throw new DiscoveryError('RESPONSE_ENCODING', 200);
  }
  if (Number(headers['content-length']) > maxBytes) throw new DiscoveryError('RESPONSE_SIZE', 200);
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new DiscoveryError('RESPONSE_SIZE', 200);
    buffers.push(Buffer.from(chunk));
  }
  return Buffer.concat(buffers, size);
}

function sameAddress(actual: string | undefined, expected: string) {
  return (
    !!actual && ipaddr.isValid(actual) && ipaddr.process(actual).toString() === ipaddr.process(expected).toString()
  );
}

const httpsPinned: RequestPinned = (url, ip, headers, maxBytes, signal, form, method) =>
  new Promise((resolve, reject) => {
    const client = request(
      url,
      {
        method: method ?? (form === undefined ? 'GET' : 'POST'),
        headers,
        signal,
        agent: false,
        family: ip.family,
        maxHeaderSize: 16 * 1024,
        rejectUnauthorized: true,
        lookup: (host, options, callback) => {
          if (host !== url.hostname) {
            callback(new DiscoveryError('DNS_POLICY'), '', ip.family);
            return;
          }
          if (options.all) callback(null, [ip]);
          else callback(null, ip.address, ip.family);
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (!sameAddress(response.socket.remoteAddress, ip.address)) {
          response.destroy();
          reject(new DiscoveryError('DNS_POLICY'));
        } else if (status !== 200 && !(method && status === 201)) {
          resolve({ status, headers: response.headers, body: null });
          response.destroy();
        } else {
          void readBody(response, response.headers, maxBytes).then(
            (body) => resolve({ status, headers: response.headers, body }),
            (error) => {
              response.destroy();
              reject(error);
            },
          );
        }
      },
    );
    client.once('socket', (socket) => {
      socket.once('secureConnect', () => {
        if (!sameAddress(socket.remoteAddress, ip.address)) client.destroy(new DiscoveryError('DNS_POLICY'));
      });
    });
    client.once('error', reject);
    client.end(form);
  });

// Single-hop, bounded requests for a server-registered OAuth issuer only.
// Credential-bearing headers and POST bodies must never follow redirects.
export async function issuerRequest(
  origin: string,
  path: string,
  signal: AbortSignal,
  token?: string,
  form?: URLSearchParams,
  basic?: string,
  write?: {method:'POST'|'PATCH'|'DELETE'; key:string; version?:string; body?:unknown},
) {
  const url = endpointUrl(origin + path);
  if (url.origin !== origin) throw new Error('Issuer mismatch');
  const addresses = await abortable(resolveHost(url.hostname), signal);
  if (!addresses.length || addresses.some((ip) => !isPublicAddress(ip.address))) throw new Error('Address refused');
  const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Encoding': 'identity' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (basic && form) headers.Authorization = 'Basic ' + basic;
  if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (write) {
    headers['Idempotency-Key'] = write.key;
    if (write.version) headers['If-Match'] = '"' + write.version + '"';
    if (write.body) headers['Content-Type'] = 'application/json';
  }
  const response = await httpsPinned(
    url,
    addresses.find((ip) => ip.family === 4) ?? addresses[0],
    headers,
    512 * 1024,
    signal,
    write ? JSON.stringify(write.body) : form?.toString(), write?.method,
  );
  const data: unknown = response.body?.length ? JSON.parse(response.body.toString('utf8')) : null;
  return { status: response.status, data, etag: response.headers.etag };
}

function decodeXml(body: Buffer) {
  try {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(body);
    const declared = /^\s*<\?xml\s+[^?]*?encoding\s*=\s*['"]([^'"]+)['"]/i.exec(xml)?.[1];
    if (declared && !/^utf-8$/i.test(declared)) throw new Error();
    return xml;
  } catch {
    throw new DiscoveryError('RESPONSE_ENCODING', 200);
  }
}

export class SecureFeedHttp implements FeedTransport {
  constructor(
    private readonly maxBytes: number,
    private readonly resolve: Resolve = resolveHost,
    private readonly retrieve: RequestPinned = httpsPinned,
  ) {}

  async fetch(input: string, options: FetchOptions, signal: AbortSignal): Promise<FeedResponse> {
    const etag = safeEtag(options.etag);
    const modified = safeModified(options.lastModified);
    const headers: Record<string, string> = {
      Accept:
        'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml;q=0.9',
    };
    if (etag) headers['If-None-Match'] = etag;
    if (modified) headers['If-Modified-Since'] = modified;
    const { url, response } = await this.download(input, headers, signal, true, !!(etag || modified));
    return {
      url,
      status: response.status === 304 ? 304 : 200,
      body: response.body === null ? null : decodeXml(response.body),
      etag: safeEtag(single(response.headers.etag)),
      lastModified: safeModified(single(response.headers['last-modified'])),
    };
  }

  async publisherHome(input: string, signal: AbortSignal) {
    const url = endpointUrl(input);
    if (url.pathname !== '/' || url.search) throw new DiscoveryError('URL_POLICY');
    const loaded = await this.download(url.href, { Accept: 'text/html' }, signal, false);
    if (!/^text\/html(?:;|$)/i.test(single(loaded.response.headers['content-type']) ?? ''))
      throw new DiscoveryError('RESPONSE_ENCODING', 200);
    return { url: loaded.url, html: new TextDecoder().decode(loaded.response.body!) };
  }

  async braveSearch(query: string, key: string, signal: AbortSignal) {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({ q: query, count: '5', safesearch: 'strict', spellcheck: 'false' }).toString();
    const { response } = await this.download(
      url.href,
      { Accept: 'application/json', 'X-Subscription-Token': key },
      signal,
      false,
    );
    return JSON.parse(new TextDecoder().decode(response.body!)) as unknown;
  }

  private async download(
    input: string,
    requestHeaders: Record<string, string>,
    signal: AbortSignal,
    follow: boolean,
    allow304 = false,
  ) {
    let current = endpointUrl(input);
    const host = current.hostname;
    const visited = new Set<string>();
    const headers = {
      ...requestHeaders,
      'Accept-Encoding': 'identity',
      'User-Agent': 'JARVIS-Discovery/0.1 (public RSS and Atom reader)',
    };
    try {
      for (let step = 0; step < 4; step++) {
        signal.throwIfAborted();
        if (visited.has(current.href)) throw new DiscoveryError('REDIRECT_POLICY');
        visited.add(current.href);
        const addresses = await abortable(this.resolve(current.hostname), signal);
        if (!addresses.length || addresses.some((ip) => ![4, 6].includes(ip.family) || !isPublicAddress(ip.address))) {
          throw new DiscoveryError('DNS_POLICY');
        }
        const pin = addresses.find((ip) => ip.family === 4) ?? addresses[0];
        const response = await abortable(this.retrieve(current, pin, headers, this.maxBytes, signal), signal);
        if (redirects.has(response.status)) {
          if (!follow) throw new DiscoveryError('REDIRECT_POLICY', response.status);
          try {
            current = endpointUrl(new URL(response.headers.location ?? '', current).href);
          } catch {
            throw new DiscoveryError('REDIRECT_POLICY', response.status);
          }
          if (current.hostname !== host) throw new DiscoveryError('REDIRECT_POLICY', response.status);
          // Give same-host redirect hops space and share the original deadline.
          await delay(250, undefined, { signal });
          continue;
        }
        if (response.status !== 200 && (response.status !== 304 || !allow304)) {
          throw new DiscoveryError('HTTP_STATUS', response.status, retryAfter(single(response.headers['retry-after'])));
        }
        if (response.status === 200 && (!response.body || response.body.length > this.maxBytes)) {
          throw new DiscoveryError('RESPONSE_SIZE', 200);
        }
        return { url: current, response };
      }
      throw new DiscoveryError('REDIRECT_POLICY');
    } catch (error) {
      if (error instanceof DiscoveryError) throw error;
      if (signal.aborted)
        throw new DiscoveryError(
          signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED',
        );
      throw new DiscoveryError('CONNECT_FAILED');
    }
  }
}
const single = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);

// Pin the public address while retaining TLS verification. No redirect hops.
export async function providerRequest(input: string, init: RequestInit) {
  const url = endpointUrl(input);
  const signal = init.signal ?? AbortSignal.timeout(15000);
  const addresses = await abortable(resolveHost(url.hostname), signal);
  if (!addresses.length || addresses.some((ip) => !isPublicAddress(ip.address))) throw new DiscoveryError('DNS_POLICY');
  const ip = addresses.find((ip) => ip.family === 4) ?? addresses[0];
  signal.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    const client = request(
      url,
      {
        method: init.method ?? 'GET',
        headers: { ...Object.fromEntries(new Headers(init.headers)), 'accept-encoding': 'identity' },
        family: ip.family,
        agent: false,
        signal,
        maxHeaderSize: 16384,
        rejectUnauthorized: true,
        lookup: (host, opts, callback) => {
          if (host !== url.hostname) return callback(new DiscoveryError('DNS_POLICY'), '', ip.family);
          if (opts.all) callback(null, [ip]);
          else callback(null, ip.address, ip.family);
        },
      },
      (res) => {
        try {
          const status = res.statusCode ?? 0;
          if (!sameAddress(res.socket.remoteAddress, ip.address) || status < 200 || (status >= 300 && status < 400))
            throw new DiscoveryError('REDIRECT_POLICY');
          const headers = new Headers();
          for (const k of ['content-type', 'retry-after']) if (res.headers[k]) headers.set(k, String(res.headers[k]));
          resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
        } catch (err) {
          res.destroy();
          reject(err);
        }
      },
    );
    client.once('error', reject);
    client.end(init.body);
  });
}

// Keep the transport boundary replaceable in isolated integration tests.
export const outbound = { issuerRequest, providerRequest };
