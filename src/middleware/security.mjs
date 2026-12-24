import { RateLimitError, ForbiddenError } from '../lib/errors.mjs';

export function createSecurityHeadersMiddleware(config) {
  const imgSources = new Set([
    "'self'",
    'data:',
    'blob:',
    'https://images.unsplash.com',
    'https://*.tile.openstreetmap.org',
    'https://unpkg.com',
    'https://www.paypalobjects.com'
  ]);
  if (config.mapTileOrigin) {
    imgSources.add(config.mapTileOrigin);
  }
  const connectSources = [
    "'self'",
    config.paypalEnv === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
    'https://www.sandbox.paypal.com',
    'https://www.paypal.com'
  ];
  const cspDirectives = [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com https://www.paypal.com https://www.sandbox.paypal.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    `img-src ${Array.from(imgSources).join(' ')}`,
    `connect-src ${connectSources.join(' ')}`,
    "frame-src 'self' https://www.sandbox.paypal.com https://www.paypal.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'"
  ].join('; ');

  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    res.setHeader('Content-Security-Policy', cspDirectives);

    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }

    next();
  };
}

export function createOriginGuardMiddleware() {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
  return (req, res, next) => {
    if (safeMethods.has(req.method)) return next();
    if (req.auth?.type === 'api_key') return next();

    const origin = req.headers.origin;
    const host = req.get('host');
    if (origin && host) {
      try {
        const originUrl = new URL(origin);
        const expectedOrigin = req.protocol
          ? new URL(`${req.protocol}://${host}`).origin
          : null;
        if (expectedOrigin) {
          if (originUrl.origin !== expectedOrigin) {
            return next(new ForbiddenError('Cross-origin state-changing request rejected.'));
          }
        } else if (originUrl.host !== host.toLowerCase()) {
          return next(new ForbiddenError('Cross-origin state-changing request rejected.'));
        }
      } catch {
        return next(new ForbiddenError('Invalid request Origin header.'));
      }
      return next();
    }

    const fetchSite = req.headers['sec-fetch-site'];
    if (typeof fetchSite === 'string' && fetchSite.toLowerCase() === 'cross-site') {
      return next(new ForbiddenError('Cross-site state-changing request rejected.'));
    }
    return next();
  };
}

export function createMemoryRateLimitStore({ windowMs = 60000 } = {}) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetTime <= now) buckets.delete(key);
    }
  }, Math.max(windowMs, 30000));
  cleanup.unref?.();

  return {
    increment(key, ttlMs = windowMs) {
      const now = Date.now();
      let entry = buckets.get(key);
      if (!entry || now > entry.resetTime) {
        entry = { count: 0, resetTime: now + ttlMs };
        buckets.set(key, entry);
      }
      entry.count += 1;
      return { count: entry.count, resetTime: entry.resetTime };
    }
  };
}

export function createRateLimiter({ maxRequests = 60, windowMs = 60000, keyPrefix = 'global', store = null } = {}) {
  const activeStore = store || createMemoryRateLimitStore({ windowMs });

  return async (req, res, next) => {
    try {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const key = `${keyPrefix}:${ip}`;
      const now = Date.now();
      const { count, resetTime } = await activeStore.increment(key, windowMs);

      const remaining = Math.max(0, maxRequests - count);
      const resetSeconds = Math.ceil((resetTime - now) / 1000);
      res.setHeader('RateLimit-Limit', String(maxRequests));
      res.setHeader('RateLimit-Remaining', String(remaining));
      res.setHeader('RateLimit-Reset', String(resetSeconds));

      if (count > maxRequests) {
        return next(new RateLimitError());
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
