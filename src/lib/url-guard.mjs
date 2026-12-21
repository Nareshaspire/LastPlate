import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ValidationError } from './errors.mjs';

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal']);

function parseIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

export function isBlockedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (isIP(mapped) === 4) return isBlockedIp(mapped);
  }

  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = parseIpv4(ip) || [];
    if (a === undefined) return true;
    if (a === 0) return true; // 0.0.0.0/8 (unspecified / "this" network)
    if (a === 10) return true; // 10.0.0.0/8 (RFC1918 private)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918 private)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918 private)
    if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    return false;
  }

  if (family === 6) {
    const normalized = ip.split('%')[0]; // strip zone ID
    if (normalized === '::' || normalized === '::1') return true; // unspecified / loopback
    if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return true; // fc00::/7 ULA private
    if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true; // fe80::/10 link-local
    if (/^ff[0-9a-f]{2}:/.test(normalized)) return true; // ff00::/8 multicast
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

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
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

export async function assertResolvableSafeWebhookUrl(rawUrl, { isProduction = false } = {}) {
  const parsed = assertSafeWebhookUrl(rawUrl, { isProduction });
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (isIP(hostname)) {
    return parsed;
  }

  const records = await lookup(hostname, { all: true, verbatim: true });
  if (!records.length) {
    throw new ValidationError('Webhook URL hostname could not be resolved.');
  }
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new ValidationError('Webhook URL resolves to a blocked loopback, private, or link-local IP address.');
    }
  }
  return parsed;
}
