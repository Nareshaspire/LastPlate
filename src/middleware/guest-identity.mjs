import { randomBytes } from 'node:crypto';
import { signGuestToken, verifyGuestToken } from '../lib/crypto.mjs';
import { AuthenticationError } from '../lib/errors.mjs';
import { isValidClientId } from '../lib/validators.mjs';

const GUEST_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

function parseCookies(cookieHeader) {
  const result = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function createGuestIdentityMiddleware(config) {
  const cookieName = config.guestCookieName || (config.isProduction ? '__Host-lp.guest' : 'lp.guest');
  const secrets = config.sessionSecrets || [];

  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[cookieName];

    req.guestClientId = null;
    req.guestCookieTampered = false;
    req.guestIdentitySource = null;

    if (rawCookie) {
      const verified = verifyGuestToken(secrets, rawCookie);
      if (verified && isValidClientId(verified)) {
        req.guestClientId = verified;
        req.guestIdentitySource = 'cookie';
      } else {
        req.guestCookieTampered = true;
      }
    }

    req.resolveGuestClientId = ({ createIfMissing = false, setCookie = true } = {}) => {
      if (req.guestCookieTampered) {
        throw new AuthenticationError('Invalid guest session cookie.');
      }
      if (req.guestClientId) {
        return req.guestClientId;
      }
      const headerVal = typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'].trim() : '';
      const chosen = isValidClientId(headerVal)
        ? headerVal
        : (createIfMissing ? `lp_guest_${randomBytes(12).toString('base64url')}` : null);
      if (!chosen) return null;

      if (setCookie && !res.headersSent) {
        const signed = signGuestToken(secrets[0], chosen);
        res.cookie(cookieName, signed, {
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: Boolean(config.isProduction),
          maxAge: GUEST_COOKIE_MAX_AGE_SECONDS * 1000
        });
      }
      req.guestClientId = chosen;
      req.guestIdentitySource = isValidClientId(headerVal) ? 'header_upgraded' : 'issued';
      return chosen;
    };

    next();
  };
}
