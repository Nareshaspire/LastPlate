import { RateLimitError, ForbiddenError } from '../lib/errors.mjs';

export function createSecurityHeadersMiddleware(config) {
  const cspDirectives = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://unpkg.com https://www.paypal.com https://www.sandbox.paypal.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://images.unsplash.com https://*.tile.openstreetmap.org https://unpkg.com https://www.paypalobjects.com",
    "connect-src 'self' https://api-m.sandbox.paypal.com https://www.sandbox.paypal.com https://www.paypal.com",
    "frame-src 'self' https://www.sandbox.paypal.com https://www.paypal.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'"
  ].join('; ');

  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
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
    if (req.headers.authorization || req.headers['x-api-key']) return next();

    const origin = req.headers.origin;
    const host = req.get('host');
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host) {
          return next(new ForbiddenError('Cross-origin state-changing request rejected.'));
        }
      } catch {
        return next(new ForbiddenError('Invalid request Origin header.'));
      }
    }
    return next();
  };
}

export function createRateLimiter({ maxRequests = 60, windowMs = 60000, keyPrefix = 'global' } = {}) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetTime <= now) buckets.delete(key);
    }
  }, Math.max(windowMs, 30000));
  cleanup.unref?.();

  return (req, res, next) => {
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let client = buckets.get(key);

    if (!client || now > client.resetTime) {
      client = { count: 0, resetTime: now + windowMs };
      buckets.set(key, client);
    }

    client.count += 1;

    const remaining = Math.max(0, maxRequests - client.count);
    const resetSeconds = Math.ceil((client.resetTime - now) / 1000);
    res.setHeader('RateLimit-Limit', String(maxRequests));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (client.count > maxRequests) {
      return next(new RateLimitError());
    }
    return next();
  };
}
