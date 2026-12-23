import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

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

export function signCheckoutToken(secret, orderId) {
  const payload = `${Number(orderId)}`;
  const sig = createHmac('sha256', secret).update(`checkout:${payload}`).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyCheckoutToken(secrets, token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [rawId, sig] = parts;
  if (!/^\d+$/.test(rawId) || !/^[a-f0-9]{64}$/i.test(sig)) return null;
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const matched = list.some((secret) => {
    const expected = createHmac('sha256', secret).update(`checkout:${rawId}`).digest('hex');
    return safeCompareHex(sig.toLowerCase(), expected);
  });
  return matched ? Number(rawId) : null;
}

export function signGuestToken(secret, guestId) {
  const payload = String(guestId || '').trim();
  const sig = createHmac('sha256', secret).update(`guest:${payload}`).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyGuestToken(secrets, token) {
  if (typeof token !== 'string') return null;
  const lastDot = token.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const guestId = token.slice(0, lastDot);
  const sig = token.slice(lastDot + 1);
  if (!/^[a-zA-Z0-9_-]{12,128}$/.test(guestId) || !/^[a-f0-9]{64}$/i.test(sig)) return null;
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const matched = list.some((secret) => {
    const expected = createHmac('sha256', secret).update(`guest:${guestId}`).digest('hex');
    return safeCompareHex(sig.toLowerCase(), expected);
  });
  return matched ? guestId : null;
}

function deriveEncryptionKey(keyMaterial) {
  return createHash('sha256').update(String(keyMaterial)).digest();
}

export function encryptSecret(plaintext, keyMaterial) {
  const key = deriveEncryptionKey(keyMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSecret(stored, keyMaterialOrList) {
  const value = String(stored ?? '');
  if (!value.startsWith('enc:v1:')) {
    // Backward compatibility for legacy unencrypted rows
    return value;
  }
  const parts = value.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed encrypted secret.');
  }
  const [, , ivHex, tagHex, ctHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(ctHex, 'hex');
  const keys = Array.isArray(keyMaterialOrList) ? keyMaterialOrList : [keyMaterialOrList];

  for (const keyMaterial of keys) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', deriveEncryptionKey(keyMaterial), iv);
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plaintext.toString('utf8');
    } catch {
      // Try next key for rotation support
    }
  }
  throw new Error('Unable to decrypt secret with configured keys.');
}
