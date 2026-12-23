import express from 'express';
import session from 'express-session';
import { join } from 'node:path';
import { z } from 'zod';
import { loadConfig } from './config/env.mjs';
import { createDatabase } from './db/client.mjs';
import { runMigrations } from './db/migrations.mjs';
import { seedDatabase } from './db/seed.mjs';
import { SqliteSessionStore } from './db/session-store.mjs';
import { AppError } from './lib/errors.mjs';
import { createLogger } from './lib/logger.mjs';
import { createMetrics } from './lib/metrics.mjs';
import { createAuthMiddleware } from './middleware/auth.mjs';
import { createCompressionMiddleware } from './middleware/compression.mjs';
import { createGuestIdentityMiddleware } from './middleware/guest-identity.mjs';
import { createIdempotencyMiddleware } from './middleware/idempotency.mjs';
import { createRequestContextMiddleware } from './middleware/request-context.mjs';
import {
  createOriginGuardMiddleware,
  createRateLimiter,
  createSecurityHeadersMiddleware
} from './middleware/security.mjs';
import { createAdminRoutes } from './routes/admin.routes.mjs';
import { createAiRoutes } from './routes/ai.routes.mjs';
import { createAlertsRoutes } from './routes/alerts.routes.mjs';
import { createAuthRoutes } from './routes/auth.routes.mjs';
import { createDocsRoutes } from './routes/docs.routes.mjs';
import { createHealthRoutes } from './routes/health.routes.mjs';
import { createListingRoutes } from './routes/listings.routes.mjs';
import { createOrderRoutes } from './routes/orders.routes.mjs';
import { createOrgRoutes } from './routes/org.routes.mjs';
import { createAiService } from './services/ai.service.mjs';
import { createAlertsService } from './services/alerts.service.mjs';
import { createAnalyticsService } from './services/analytics.service.mjs';
import { createAuditService } from './services/audit.service.mjs';
import { createAuthService } from './services/auth.service.mjs';
import { createListingService } from './services/listing.service.mjs';
import { createOrderService } from './services/order.service.mjs';
import { createOrgService } from './services/org.service.mjs';
import { createWebhookService } from './services/webhook.service.mjs';

export function createApp({ configOverrides = {}, skipSeed = false } = {}) {
  const config = loadConfig(configOverrides);
  const logger = createLogger(config.isTest && !configOverrides.LOG_LEVEL ? 'error' : config.logLevel);
  const metrics = createMetrics();

  if (config.isProduction && config.usingDefaultSessionSecret) {
    throw new Error('SESSION_SECRET environment variable must be set to a strong non-default value in production.');
  }

  const db = createDatabase(config.databasePath);
  runMigrations(db);
  if (!skipSeed && !config.isProduction) {
    seedDatabase(db);
  }

  const sessionStore = new SqliteSessionStore(db);

  const auditService = createAuditService({ db, logger });
  const webhookService = createWebhookService({ db, config, logger, metrics });
  const authService = createAuthService({ db, audit: auditService, metrics });
  const listingService = createListingService({ db, audit: auditService, webhooks: webhookService });
  const orderService = createOrderService({
    db,
    config,
    audit: auditService,
    webhooks: webhookService,
    logger,
    metrics
  });
  const aiService = createAiService({ db, config, logger, metrics });
  const alertsService = createAlertsService({ db });
  const orgService = createOrgService({ db, audit: auditService, config });
  const analyticsService = createAnalyticsService({ db });

  const authMiddleware = createAuthMiddleware({ db });
  const idempotency = createIdempotencyMiddleware({ db });
  const authLimiter = createRateLimiter({ maxRequests: config.isTest ? 500 : 25, windowMs: 60000, keyPrefix: 'auth' });
  const aiLimiter = createRateLimiter({ maxRequests: config.isTest ? 500 : 30, windowMs: 60000, keyPrefix: 'ai' });
  const apiLimiter = createRateLimiter({ maxRequests: config.isTest ? 2000 : 180, windowMs: 60000, keyPrefix: 'api' });

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
  }

  app.use(createRequestContextMiddleware({ logger, metrics }));
  app.use(createCompressionMiddleware());
  app.use(createSecurityHeadersMiddleware(config));
  app.use(express.json({ limit: '1mb' }));
  app.use(session({
    name: config.sessionCookieName,
    store: sessionStore,
    secret: config.sessionSecrets,
    resave: false,
    saveUninitialized: false,
    cookie: {
      path: '/',
      sameSite: 'lax',
      httpOnly: true,
      secure: config.isProduction,
      maxAge: 1000 * 60 * 60 * 24 * 7
    }
  }));
  app.use(authMiddleware.resolveAuth);
  app.use(createGuestIdentityMiddleware(config));
  app.use('/api', apiLimiter);
  app.use('/api', createOriginGuardMiddleware());

  app.use('/api', createHealthRoutes({ db, config, metrics, authMiddleware }));
  app.use('/api/docs', createDocsRoutes());
  app.use('/api/auth', createAuthRoutes({ authService, authMiddleware, authLimiter, config }));
  app.use('/api', createListingRoutes({ listingService, authMiddleware }));
  app.use('/api', createOrderRoutes({ orderService, authMiddleware, idempotency }));
  app.use('/api/ai', createAiRoutes({ aiService, config, aiLimiter, authMiddleware }));
  app.use('/api/alerts', createAlertsRoutes({ alertsService }));
  app.use('/api/org', createOrgRoutes({ orgService, analyticsService, auditService, webhookService, authMiddleware }));
  app.use('/api/admin', createAdminRoutes({ analyticsService, auditService, authMiddleware }));

  // Unknown API routes return structured 404 JSON instead of index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  app.use(express.static(config.publicDir, {
    maxAge: '7d',
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(?:png|webp|avif|svg|ico|jpg|jpeg)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
  // Serve SPA shell only for extensionless non-API routes so missing assets return 404
  app.get(/^\/(?!api\b)[^.]*$/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(join(config.publicDir, 'index.html'));
  });
  app.use((_req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  app.use((error, req, res, _next) => {
    if (error instanceof z.ZodError) {
      const issues = error.issues || error.errors || [];
      return res.status(400).json({
        error: issues[0]?.message || 'Invalid request.',
        code: 'VALIDATION_ERROR',
        details: issues,
        requestId: req.requestId
      });
    }
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
        requestId: req.requestId
      });
    }
    logger.error('unhandled_server_error', { error, path: req.originalUrl });
    return res.status(500).json({
      error: 'Something went wrong.',
      code: 'INTERNAL_ERROR',
      requestId: req.requestId
    });
  });

  let retrySweepActive = false;
  const expiryInterval = setInterval(() => {
    try {
      const expired = orderService.expireStaleOrders();
      if (expired > 0) {
        logger.info('expired_stale_orders', { count: expired });
      }
    } catch (error) {
      logger.warn('order_expiry_sweep_failed', { error });
    }
    if (!retrySweepActive) {
      retrySweepActive = true;
      webhookService.processPendingRetries().then((retried) => {
        if (retried > 0) {
          logger.info('retried_webhooks', { count: retried });
        }
      }).catch((error) => {
        logger.warn('webhook_retry_sweep_failed', { error });
      }).finally(() => {
        retrySweepActive = false;
      });
    }
  }, 60 * 1000);
  expiryInterval.unref?.();

  function closeResources() {
    clearInterval(expiryInterval);
    sessionStore.close();
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
  }

  app.locals.config = config;
  app.locals.db = db;
  app.locals.logger = logger;
  app.locals.metrics = metrics;
  app.locals.orderService = orderService;
  app.locals.closeResources = closeResources;

  return { app, db, config, logger, metrics, orderService, closeResources };
}
