import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { ValidationError } from './errors.mjs';

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal']);

function parseIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function expandIpv6(rawIp) {
  let addr = rawIp.split('%')[0];
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.includes('.')) {
    const v4 = parseIpv4(addr.slice(lastColon + 1));
    if (!v4) return null;
    const h1 = ((v4[0] << 8) | v4[1]).toString(16);
    const h2 = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${h1}:${h2}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fillCount = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (fillCount < 0 || (halves.length === 1 && left.length !== 8)) return null;

  const groups = [...left, ...new Array(fillCount).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function embeddedIpv4(h1, h2) {
  return `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
}

export function isBlockedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  const family = isIP(ip);
  if (family === 4) {
    const [a, b, c] = parseIpv4(ip) || [];
    if (a === undefined) return true;
    if (a === 0) return true; // 0.0.0.0/8 (unspecified / "this" network)
    if (a === 10) return true; // 10.0.0.0/8 (RFC1918 private)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918 private)
    if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918 private)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (RFC2544 benchmarking)
    if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
    if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
    if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    return false;
  }

  if (family === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;

    const allZeroFirst6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (allZeroFirst6 && g[6] === 0 && g[7] === 0) return true; // ::/128 unspecified
    if (allZeroFirst6 && g[6] === 0 && g[7] === 1) return true; // ::1/128 loopback
    if (allZeroFirst6) return true; // ::/96 deprecated IPv4-compatible

    // ::ffff:0:0/96 IPv4-mapped IPv6 (covers both dotted and hex-normalized forms)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isBlockedIp(embeddedIpv4(g[6], g[7]));
    }
    // 64:ff9b::/96 NAT64 well-known prefix (and 64:ff9b:1::/48 local-use)
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isBlockedIp(embeddedIpv4(g[6], g[7]));
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
    // 100::/64 discard-only
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001:0000::/32 Teredo & 2001:db8::/32 documentation
    if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8)) return true;
    // 2002::/16 6to4
    if (g[0] === 0x2002) return isBlockedIp(embeddedIpv4(g[1], g[2]));

    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA private
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }

  return false;
}

export function assertSafeWebhookUrl(rawUrl, { isProduction = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new ValidationError('Invalid webhook URL.');
  }

  const allowedProtocols = isProduction ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new ValidationError(
      isProduction
        ? 'Webhook URL must use https:// in production.'
        : 'Webhook URL must use http:// or https://.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new ValidationError('Webhook URL must not include embedded credentials.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new ValidationError('Webhook URL hostname is not permitted.');
  }

  if (isIP(hostname) && isBlockedIp(hostname)) {
    throw new ValidationError('Webhook URL must not target loopback, private, or link-local IP addresses.');
  }

  return parsed;
}

export async function resolveSafeWebhookTarget(rawUrl, { isProduction = false, lookupImpl = lookup } = {}) {
  const parsed = assertSafeWebhookUrl(rawUrl, { isProduction });
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');

  if (isIP(hostname)) {
    return { url: parsed, pinnedIp: hostname, family: isIP(hostname) };
  }

  const records = await lookupImpl(hostname, { all: true, verbatim: true });
  if (!records.length) {
    throw new ValidationError('Webhook URL hostname could not be resolved.');
  }
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new ValidationError('Webhook URL resolves to a blocked loopback, private, or link-local IP address.');
    }
  }
  const primary = records[0];
  return { url: parsed, pinnedIp: primary.address, family: isIP(primary.address) || primary.family || 4 };
}

export async function assertResolvableSafeWebhookUrl(rawUrl, options = {}) {
  const { url } = await resolveSafeWebhookTarget(rawUrl, options);
  return url;
}

export function pinnedWebhookPost({ url, pinnedIp, family, headers = {}, body = '', signal = null }) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'content-length': Buffer.byteLength(body, 'utf8')
        },
        servername: url.protocol === 'https:' ? url.hostname.replace(/^\[|\]$/g, '') : undefined,
        lookup: (_host, opts, cb) => {
          if (opts?.all) return cb(null, [{ address: pinnedIp, family }]);
          return cb(null, pinnedIp, family);
        },
        signal: signal || undefined
      },
      (res) => {
        const statusCode = res.statusCode || 0;
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          reject(new Error('Webhook redirect rejected.'));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= 16_384) chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: statusCode,
            ok: statusCode >= 200 && statusCode < 300,
            text: async () => text
          });
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}
