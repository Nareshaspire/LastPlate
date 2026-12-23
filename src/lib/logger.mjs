import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'secret',
  'sessionsecret',
  'apikey',
  'api_key',
  'authorization',
  'token',
  'paypal_client_secret',
  'openai_api_key',
  'cookie',
  'checkouttoken',
  'checkout_token',
  'signingsecret',
  'signing_secret',
  'x-client-id',
  'x_client_id'
]);

function sanitize(value, depth = 0) {
  if (depth > 4 || value == null) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      code: value.code
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = sanitize(val, depth + 1);
      }
    }
    return clean;
  }
  return value;
}

export function createLogger(minLevel = 'info') {
  const threshold = Object.hasOwn(LEVELS, minLevel) ? LEVELS[minLevel] : LEVELS.info;

  function emit(level, message, meta = {}) {
    const levelValue = Object.hasOwn(LEVELS, level) ? LEVELS[level] : LEVELS.info;
    if (levelValue < threshold) return;
    const ctx = requestContext.getStore() || {};
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      ...(ctx.userId ? { userId: ctx.userId } : {}),
      ...(ctx.organizationId ? { organizationId: ctx.organizationId } : {}),
      ...sanitize(meta)
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'warn') {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  return {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta)
  };
}
