import { hashToken } from '../lib/crypto.mjs';
import { ConflictError } from '../lib/errors.mjs';

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

export function createIdempotencyMiddleware({ db, ttlMs = 1000 * 60 * 60 * 24 }) {
  const inFlight = new Map();

  return (req, res, next) => {
    const rawKey = req.headers['idempotency-key'];
    if (!rawKey || typeof rawKey !== 'string') return next();

    const key = rawKey.trim().slice(0, 128);
    if (!key) return next();

    const path = `${req.baseUrl || ''}${req.path}`;
    const lockKey = `${key}|${req.method}|${path}`;
    const requestHash = hashToken(canonicalStringify(req.body || {}));
    const now = Date.now();

    db.prepare('DELETE FROM idempotency_records WHERE expires_at <= ?').run(now);

    const existing = db.prepare(`
      SELECT request_hash, status_code, response_json
      FROM idempotency_records
      WHERE key = ? AND method = ? AND path = ?
    `).get(key, req.method, path);

    if (existing) {
      if (existing.request_hash !== requestHash) {
        return next(new ConflictError('Idempotency-Key already used with a different request payload.'));
      }
      res.setHeader('Idempotency-Replayed', 'true');
      return res.status(existing.status_code).json(JSON.parse(existing.response_json));
    }

    if (inFlight.has(lockKey)) {
      const inflightHash = inFlight.get(lockKey);
      if (inflightHash !== requestHash) {
        return next(new ConflictError('Idempotency-Key already used with a different request payload.'));
      }
      return next(new ConflictError('A request with this Idempotency-Key is already in progress. Please retry shortly.'));
    }

    inFlight.set(lockKey, requestHash);
    const releaseLock = () => inFlight.delete(lockKey);
    res.once('finish', releaseLock);
    res.once('close', releaseLock);

    const originalJson = res.json.bind(res);
    res.json = (payload) => {
      if (res.statusCode < 500) {
        try {
          db.prepare(`
            INSERT OR IGNORE INTO idempotency_records (key, method, path, request_hash, status_code, response_json, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(key, req.method, path, requestHash, res.statusCode, JSON.stringify(payload), Date.now() + ttlMs);
        } catch {
          // Best-effort idempotency persistence
        }
      }
      return originalJson(payload);
    };

    return next();
  };
}
