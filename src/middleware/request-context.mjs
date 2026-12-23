import { randomUUID } from 'node:crypto';
import { requestContext } from '../lib/logger.mjs';

export function createRequestContextMiddleware({ logger, metrics }) {
  return (req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    const requestId = (typeof incomingId === 'string' && incomingId.trim().slice(0, 64)) || randomUUID();
    const start = process.hrtime.bigint();

    res.setHeader('X-Request-Id', requestId);

    const store = {
      requestId,
      ip: req.ip || req.socket?.remoteAddress || 'unknown',
      userId: null,
      organizationId: null
    };

    requestContext.run(store, () => {
      req.requestId = requestId;
      req.ctx = store;

      res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
        const routePattern = req.route?.path ? `${req.baseUrl || ''}${req.route.path}` : 'unmatched';
        metrics.recordHttpRequest(req.method, routePattern, res.statusCode, durationMs);

        if (req.path.startsWith('/api/')) {
          logger.info('http_request', {
            method: req.method,
            path: req.originalUrl,
            statusCode: res.statusCode,
            durationMs: Number(durationMs.toFixed(2))
          });
        }
      });

      next();
    });
  };
}
