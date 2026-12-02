import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function generatePickupCode() {
  return `LP-${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function generateApiKey() {
  const token = randomBytes(24).toString('base64url');
  const raw = `lp_live_${token}`;
  const prefix = raw.slice(0, 16);
  const hash = hashToken(raw);
  return { raw, prefix, hash };
}

export function generateWebhookSecret() {
  return `whsec_${randomBytes(24).toString('hex')}`;
}

export function hashToken(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  const signedPayload = `${timestamp}.${rawBody}`;
  return createHmac('sha256', secret).update(signedPayload).digest('hex');
}

export function safeCompareHex(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
