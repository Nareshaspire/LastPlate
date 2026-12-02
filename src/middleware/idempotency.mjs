import { hashToken } from '../lib/crypto.mjs';
import { ConflictError } from '../lib/errors.mjs';

export function createIdempotencyMiddleware({ db, ttlMs = 1000 * 60 * 60 * 24 }) {
  return (req, res, next) => {
    const rawKey = req.headers['idempotency-key'];
    if (!rawKey || typeof rawKey !== 'string') return next();

    const key = rawKey.trim().slice(0, 128);
    if (!key) return next();

    const path = `${req.baseUrl || ''}${req.path}`;
    const requestHash = hashToken(JSON.stringify(req.body || {}));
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
