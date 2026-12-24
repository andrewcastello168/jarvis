import { z } from 'zod';
import { parseDocument } from 'htmlparser2';
import { SaxesParser } from 'saxes';
import { canonicalLink, publicLink } from './urls.js';
import {
  DiscoveryError,
  maxItemsPerFeed,
  type Article,
  type ConnectorKind,
  type ImageMetadata,
  type ParsedFeed,
  type SourceConnector,
} from './types.js';

type Xml = { name: string; ns: string; attrs: Record<string, string>; children: (Xml | string)[] };
const atomNamespace = 'http://www.w3.org/2005/Atom';
const mediaNamespace = 'http://search.yahoo.com/mrss/';
const dcNamespace = 'http://purl.org/dc/elements/1.1/';
const contentNamespace = 'http://purl.org/rss/1.0/modules/content/';
const ignored = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'template',
  'svg',
  'math',
  'noscript',
  'head',
  'canvas',
]);

function parseXml(input: string) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Xml[] = [];
  let root: Xml | undefined;
  let nodes = 0;
  const text = (value: string) => {
    stack.at(-1)?.children.push(value);
  };
  parser.on('doctype', () => {
    throw new DiscoveryError('XML_POLICY', 200);
  });
  parser.on('error', () => {
    throw new DiscoveryError('XML_INVALID', 200);
  });
  parser.on('opentag', (tag) => {
    const attrs = Object.values(tag.attributes);
    if (stack.length >= 48 || ++nodes > 22000 || attrs.length > 64) throw new DiscoveryError('XML_POLICY', 200);
    const element: Xml = {
      name: tag.local,
      ns: tag.uri,
      attrs: Object.fromEntries(
        attrs
          .filter((attribute) => !attribute.prefix || attribute.prefix === 'xml')
          .map((attribute) => [attribute.name, attribute.value]),
      ),
      children: [],
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    stack.push(element);
  });
  parser.on('closetag', () => {
    stack.pop();
  });
  parser.on('text', text);
  parser.on('cdata', text);
  parser.write(input).close();
  if (!root) throw new DiscoveryError('XML_INVALID', 200);
  return root;
}

const xmlText = (node?: Xml): string =>
  node
    ? node.children
        .map((child) =>
          typeof child === 'string' ? child : ignored.has(child.name.toLowerCase()) ? '' : xmlText(child),
        )
        .join(' ')
    : '';
const children = (node: Xml, name: string, ns = node.ns) =>
  node.children.filter((child): child is Xml => typeof child !== 'string' && child.name === name && child.ns === ns);
const child = (node: Xml, name: string, ns = node.ns) => children(node, name, ns)[0];

export function cleanText(input: string, limit: number) {
  return Array.from(
    input
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim(),
  )
    .slice(0, limit)
    .join('');
}

type HtmlNode = { type: string; data?: string; name?: string; children?: HtmlNode[] };
export function plainText(input: string, limit: number) {
  const root = parseDocument(input, { decodeEntities: true });
  const stack: HtmlNode[] = [root];
  const words: string[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'text' && node.data) words.push(node.data);
    if (node.name && ignored.has(node.name)) continue;
    for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--) stack.push(node.children![index]);
  }
  return cleanText(words.join(' '), limit);
}

const content = (node: Xml | undefined, limit: number) => plainText(xmlText(node), limit);
const raw = (node: Xml | undefined) => xmlText(node).trim();
const baseFor = (node: Xml, inherited: URL) => publicLink(node.attrs['xml:base'], inherited) ?? inherited;
const lang = (value: string | undefined) =>
  value && /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,4}$/i.test(value) && value.length <= 35 ? value.toLowerCase() : null;
const date = (value: string) => {
  if (!value || value.length > 80 || !/\d{4}/.test(value)) return null;
  const time = new Date(value);
  return Number.isNaN(+time) || time.getUTCFullYear() < 1900 || +time > Date.now() + 86_400_000 ? null : time;
};
const topicsFor = (node: Xml) =>
  [
    ...new Set(
      [
        ...children(node, 'category').map((category) =>
          plainText(category.attrs.term ?? raw(category), 60).toLowerCase(),
        ),
        ...children(node, 'subject', dcNamespace).map((subject) => content(subject, 60).toLowerCase()),
      ].filter(Boolean),
    ),
  ].slice(0, 12);

function atomLink(node: Xml, base: URL) {
  for (const link of children(node, 'link')) {
    if (
      (link.attrs.rel && link.attrs.rel !== 'alternate') ||
      (link.attrs.type && !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(link.attrs.type))
    )
      continue;
    const url = canonicalLink(link.attrs.href, baseFor(link, base));
    if (url) return url;
  }
  return null;
}

function imageFor(node: Xml, base: URL): ImageMetadata | null {
  const group = child(node, 'group', mediaNamespace);
  const images = [
    ...children(node, 'thumbnail', mediaNamespace),
    ...children(node, 'content', mediaNamespace),
    ...(group ? [...children(group, 'thumbnail', mediaNamespace), ...children(group, 'content', mediaNamespace)] : []),
    ...children(node, 'enclosure'),
    ...children(node, 'link').filter((link) => link.attrs.rel === 'enclosure'),
  ];
  for (const image of images) {
    if (image.name !== 'thumbnail' && image.attrs.medium !== 'image' && !/^image\//i.test(image.attrs.type ?? ''))
      continue;
    const url = publicLink(image.attrs.url ?? image.attrs.href, baseFor(image, base));
    if (!url) continue;
    const dimensions = (value: string | undefined) =>
      Number.isInteger(Number(value)) && +value! > 0 && +value! <= 16384 ? +value! : undefined;
    return { url: url.href, width: dimensions(image.attrs.width), height: dimensions(image.attrs.height) };
  }
  return null;
}

function parseItem(
  node: Xml,
  kind: ConnectorKind,
  base: URL,
  language: string | null,
  allowFullContent: boolean,
): Article | null {
  const origin = baseFor(node, base);
  const guid = child(node, 'guid');
  const externalId = cleanText(raw(kind === 'rss' ? guid : child(node, 'id')), 512) || null;
  const link =
    kind === 'atom'
      ? atomLink(node, origin)
      : (canonicalLink(raw(child(node, 'link')), origin) ??
        (guid && guid.attrs.isPermaLink?.toLowerCase() !== 'false' && /^https:\/\//i.test(raw(guid))
          ? canonicalLink(raw(guid), origin)
          : null));
  const title = content(child(node, 'title'), 300);
  if (!link || !title) return null;
  const excerpt = content(child(node, kind === 'rss' ? 'description' : 'summary'), 700);
  const body = kind === 'rss' ? child(node, 'encoded', contentNamespace) : child(node, 'content');
  const author = child(node, 'author');
  const creator = content(child(node, 'creator', dcNamespace), 160);
  return {
    externalId,
    canonicalUrl: link,
    title,
    excerpt,
    content: allowFullContent && !body?.attrs.src ? content(body, 12000) || null : null,
    author:
      (author && (kind === 'atom' ? content(child(author, 'name'), 160) : content(author, 160))) || creator || null,
    image: imageFor(node, origin),
    topics: topicsFor(node),
    language: lang(node.attrs['xml:lang']) ?? language,
    publishedAt:
      date(raw(child(node, kind === 'rss' ? 'pubDate' : 'published'))) ??
      date(raw(child(node, kind === 'rss' ? 'date' : 'updated', kind === 'rss' ? dcNamespace : node.ns))),
  };
}

function rootOf(node: Xml, kind?: ConnectorKind) {
  if (node.name === 'rss' && !node.ns && node.attrs.version === '2.0' && (!kind || kind === 'rss')) {
    const channel = child(node, 'channel');
    if (channel) return { node: channel, kind: 'rss' as const };
  }
  if (node.name === 'feed' && node.ns === atomNamespace && (!kind || kind === 'atom'))
    return { node, kind: 'atom' as const };
  throw new DiscoveryError('CONNECTOR_MISMATCH', 200);
}

function normalize(root: Xml, endpoint: URL, allowFullContent: boolean, expected?: ConnectorKind): ParsedFeed {
  const { node, kind } = rootOf(root, expected);
  const base = root === node ? baseFor(root, endpoint) : baseFor(node, baseFor(root, endpoint));
  const entries = children(node, kind === 'rss' ? 'item' : 'entry').slice(0, maxItemsPerFeed);
  const language = lang(node.attrs['xml:lang']) ?? lang(root.attrs['xml:lang']) ?? lang(raw(child(node, 'language')));
  return {
    kind,
    externalId: cleanText(raw(child(node, 'id', kind === 'rss' ? atomNamespace : node.ns)), 512) || null,
    name: content(child(node, 'title'), 120),
    description: content(child(node, kind === 'rss' ? 'description' : 'subtitle'), 500),
    websiteUrl: kind === 'atom' ? atomLink(node, base) : canonicalLink(raw(child(node, 'link')), base),
    language,
    topics: topicsFor(node),
    fetchedItems: entries.length,
    items: entries.flatMap((entry) => parseItem(entry, kind, base, language, allowFullContent) ?? []),
  };
}

// Public JSON Feed 1.0/1.1 only. Apply the same URL, attribution and content policies as XML.
function parseJsonFeed(body: string, url: URL, allow: boolean): ParsedFeed {
  const text = z.string().optional();
  const item = z.object({
    id: z.string().min(1).max(512),
    title: z.string(),
    url: z.string(),
    summary: text,
    content_text: text,
    content_html: text,
    date_published: text,
    image: text,
    language: text,
    tags: z.array(z.string()).optional(),
    authors: z.array(z.object({ name: text })).optional(),
  });
  try {
    const feed = z
      .object({
        version: z.enum(['https://jsonfeed.org/version/1', 'https://jsonfeed.org/version/1.1']),
        title: z.string(),
        description: text,
        language: text,
        home_page_url: text,
        items: z.array(z.unknown()),
      })
      .parse(JSON.parse(body));
    const entries = feed.items.slice(0, maxItemsPerFeed);
    return {
      kind: 'jsonfeed',
      name: plainText(feed.title, 120),
      description: plainText(feed.description ?? '', 500),
      externalId: null,
      websiteUrl: canonicalLink(feed.home_page_url, url),
      language: lang(feed.language),
      topics: [],
      fetchedItems: entries.length,
      items: entries.flatMap((raw) => {
        const parsed = item.safeParse(raw);
        if (!parsed.success) return [];
        const a = parsed.data;
        const canonicalUrl = canonicalLink(a.url, url),
          title = plainText(a.title, 300);
        if (!canonicalUrl || !title) return [];
        const content = plainText(a.content_text ?? a.content_html ?? '', 20000);
        const image = publicLink(a.image, url);
        return [
          {
            canonicalUrl,
            title,
            externalId: cleanText(a.id, 512),
            excerpt: plainText(a.summary ?? content, 500),
            content: allow && content ? content : null,
            author: plainText(a.authors?.[0]?.name ?? '', 160) || null,
            language: lang(a.language ?? feed.language),
            topics: (a.tags ?? [])
              .slice(0, 12)
              .map((t) => plainText(t, 60))
              .filter(Boolean),
            publishedAt: date(a.date_published ?? ''),
            image: image ? { url: image.href } : null,
          },
        ];
      }),
    };
  } catch {
    throw new DiscoveryError('CONNECTOR_MISMATCH', 200);
  }
}

const connectors: Record<ConnectorKind, SourceConnector> = {
  jsonfeed: { kind: 'jsonfeed', parse: parseJsonFeed },
  rss: { kind: 'rss', parse: (xml, url, allow) => normalize(parseXml(xml), url, allow, 'rss') },
  atom: { kind: 'atom', parse: (xml, url, allow) => normalize(parseXml(xml), url, allow, 'atom') },
};

// To add a future public API, introduce an explicit registry entry and schema migration.
export function parseFeed(xml: string, url: URL, allowFullContent: boolean, kind?: ConnectorKind) {
  if (!kind && xml.trimStart().startsWith('{')) return parseJsonFeed(xml, url, allowFullContent);
  return kind ? connectors[kind].parse(xml, url, allowFullContent) : normalize(parseXml(xml), url, allowFullContent);
}
