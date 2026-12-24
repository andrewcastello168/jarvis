import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { DiscoveryError } from './types.js';

export function isPublicAddress(value: string) {
  if (!isIP(value) || value.includes('%')) return false;
  const ip = ipaddr.parse(value);
  if (ip.kind() === 'ipv4') {
    const address = ip as ipaddr.IPv4;
    // 192.0.0.0/24 is protocol assignment space. 198.18.0.0/15 is reserved for benchmarks.
    return address.range() === 'unicast' && !address.match(ipaddr.IPv4.parse('192.0.0.0'), 24) &&
      !address.match(ipaddr.IPv4.parse('192.88.99.0'), 24) && !address.match(ipaddr.IPv4.parse('198.18.0.0'), 15);
  }
  const address = ip as ipaddr.IPv6;
  // Permit native global unicast only. Exclude IETF assignments, transition and documentation ranges.
  return address.range() === 'unicast' && address.match(ipaddr.IPv6.parse('2000::'), 3) &&
    !address.match(ipaddr.IPv6.parse('2001::'), 23) && !address.match(ipaddr.IPv6.parse('3fff::'), 20);
}

function hostname(url: URL) { return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, ''); }

function website(value: string, base?: URL) {
  if (value.length > 2000 || /[\u0000-\u001f\u007f]/u.test(value)) throw new DiscoveryError('URL_POLICY');
  let url: URL;
  try { url = new URL(value, base); } catch { throw new DiscoveryError('URL_POLICY'); }
  const host = hostname(url);
  const local = ['localhost', 'local', 'internal', 'lan', 'home', 'invalid', 'onion', 'test', 'arpa'];
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !host || url.hostname.endsWith('.') ||
    (isIP(host) ? !isPublicAddress(host) : !host.includes('.') || local.some(suffix => host.endsWith('.' + suffix)))) {
    throw new DiscoveryError('URL_POLICY');
  }
  url.hash = '';
  if (url.href.length > 2000) throw new DiscoveryError('URL_POLICY');
  return url;
}

export function endpointUrl(value: string) {
  const url = website(value);
  // RSS and Atom are HTTPS on the ordinary port and use named publishers.
  if (isIP(hostname(url)) || [...url.searchParams.keys()].some(key =>
    /^(?:api[_-]?key|token|access[_-]?token|auth|authorization|password|secret|signature)$/i.test(key))) {
    throw new DiscoveryError('URL_POLICY');
  }
  return url;
}

export function publicLink(value: string | undefined, base?: URL) {
  if (!value?.trim()) return null;
  try { return website(value.trim(), base); } catch { return null; }
}

const trackers = new Set(['fbclid', 'gclid', 'dclid', 'igshid', 'mc_cid', 'mc_eid']);
export function canonicalLink(value: string | undefined, base: URL) {
  const url = publicLink(value, base);
  if (!url) return null;
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || trackers.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  // Preserve the order and values of all other parameters and the publisher's path.
  return url.href;
}
