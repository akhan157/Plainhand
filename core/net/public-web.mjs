// Which addresses Plainhand may reach, and how it reaches them. Employer sites are public
// HTTPS hosts only: never loopback, private ranges, mDNS names or NAT64 back doors.
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[[0-9a-f:.]*\])$/i;
const PRIVATE_RANGES = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) PRIVATE_RANGES.addSubnet(net, bits, 'ipv4');
// The local-use NAT64 prefix (64:ff9b:1::/48) reaches whatever the operator maps it to.
for (const [net, bits] of [['::', 127], ['::1', 128], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE_RANGES.addSubnet(net, bits, 'ipv6');
const NAT64 = new BlockList();
NAT64.addSubnet('64:ff9b::', 96, 'ipv6');
// The well-known NAT64 prefix (64:ff9b::/96) carries an IPv4 address in its last 32 bits
// that the network's gateway connects to: 64:ff9b::a00:1 reaches 10.0.0.1. That address
// is checked, so a DNS64 network still reaches public sites.
function nat64Target(address) {
  if (!NAT64.check(address, 'ipv6')) return null;
  const tail = address.split(':').slice(-2);
  if (tail[1]?.includes('.')) return tail[1];
  const [high, low] = tail.map(part => parseInt(part || '0', 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}
// True for a loopback, private, link-local or multicast IP address (IPv4-mapped IPv6
// included: BlockList matches IPv4 rules against ::ffff:a.b.c.d).
export const privateAddress = address => {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (PRIVATE_RANGES.check(address, family)) return true;
  const embedded = family === 'ipv6' && nat64Target(address);
  return Boolean(embedded) && PRIVATE_RANGES.check(embedded, 'ipv4');
};
const resolvedHosts = new Map();
// True when a hostname is, or resolves to, a loopback, private, link-local or
// multicast address. Checked on every browser request, so a public-looking name
// pointing at the candidate's own network is refused too.
export async function privateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(hostname)) return true;
  const blocked = privateAddress;
  if (isIP(host)) return blocked(host);
  if (!resolvedHosts.has(host)) {
    resolvedHosts.set(host, lookup(host, { all: true }).then(list => list.some(a => blocked(a.address)), () => false));
    setTimeout(() => resolvedHosts.delete(host), 60_000).unref();
  }
  return resolvedHosts.get(host);
}

export function jobUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a complete HTTPS job URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Use an HTTPS job URL without credentials or custom ports.');
  if (PRIVATE_HOST.test(url.hostname)) throw new Error('Use a public job URL; local and private addresses are not supported.');
  // Keep SPA hash routes (#/jobs/1, #!/jobs/1); drop plain page anchors (#apply).
  if (!/^#!?\/./.test(url.hash)) url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^ref$|^source$/i.test(key)) url.searchParams.delete(key);
  return url.href;
}
// Job boards whose terms prohibit automated use. Plainhand saves their postings but
// never opens them in its browser; applying goes to the employer's own site.
const BOARD_HOST = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|simplyhired\.com|joinhandshake\.com|wellfound\.com)$/i;
export function isBoardUrl(value) { try { return BOARD_HOST.test(new URL(value).hostname); } catch { return false; } }
// The registrable part of a host, roughly: the last two labels, or three under a
// two-letter country code with a short second level (acme.co.uk).
export function siteRoot(value) {
  const labels = new URL(value).hostname.toLowerCase().split('.');
  const keep = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

// Resolves the name once and connects only to the addresses that passed the check, so
// a name cannot look public to privateHost and then resolve to a private address when
// the connection is made (DNS rebinding).
export function publicLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(entry => privateAddress(entry.address))) return callback(Object.assign(new Error(`${hostname} resolves to a private network address.`), { code: 'EPRIVATE' }));
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
// HTTPS through publicLookup, returned as a fetch Response. Redirects are not followed
// (callers check each hop) and no compression is requested. GET by default; board
// discovery also sends Workday's one JSON search POST through it.
export function pinnedFetch(target, { headers = {}, signal, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(String(body));
    const request = https.request(target, { method, headers: payload ? { ...headers, 'content-length': String(payload.length) } : headers, signal, lookup: publicLookup }, res => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) for (const item of [].concat(value ?? [])) responseHeaders.append(key, String(item));
      const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
      if (NULL_BODY.has(status)) { res.resume(); return resolve(new Response(null, { status, headers: responseHeaders })); }
      resolve(new Response(Readable.toWeb(res), { status, headers: responseHeaders }));
    });
    request.on('error', reject);
    request.end(payload || undefined);
  });
}

