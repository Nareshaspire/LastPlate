import { Router } from 'express';
import { getMigrationVersion } from '../db/migrations.mjs';

export function createHealthRoutes({ db, config, metrics, authMiddleware }) {
  const router = Router();

  router.get('/config', (_req, res) => {
    res.json({
      paypalConfigured: config.paypalConfigured,
      paypalClientId: config.paypalConfigured ? config.paypalClientId : '',
      currency: config.currency,
      co2KgPerMeal: config.co2KgPerMeal ?? 2.45,
      aiConfigured: config.aiConfigured,
      environment: config.nodeEnv,
      mapTileUrl: config.mapTileUrl,
      mapTileAttribution: config.mapTileAttribution
    });
  });

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      time: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime())
    });
  });

  router.get('/health/live', (_req, res) => {
    res.json({ status: 'live', time: new Date().toISOString() });
  });

  router.get('/health/ready', (_req, res) => {
    try {
      const check = db.prepare('SELECT 1 AS ok').get();
      const schemaVersion = getMigrationVersion(db);
      if (check?.ok !== 1) throw new Error('Database ping failed');
      res.json({
        status: 'ready',
        database: 'ok',
        schemaVersion,
        time: new Date().toISOString()
      });
    } catch (error) {
      res.status(503).json({
        status: 'not_ready',
        database: 'error',
        error: error.message
      });
    }
  });

  router.get('/metrics', authMiddleware.requirePlatformAdmin, (req, res) => {
    res.setHeader('Vary', 'Accept');
    const wantsPrometheus = req.query.format === 'prometheus' ||
      (req.headers.accept && req.headers.accept.includes('text/plain'));
    if (wantsPrometheus) {
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      return res.send(metrics.renderPrometheus());
    }
    return res.json(metrics.getSnapshot());
  });

  return router;
}
