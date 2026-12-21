import { Router } from 'express';
import { z } from 'zod';
import { ValidationError } from '../lib/errors.mjs';

const clientIdSchema = z.string().trim().regex(/^[a-zA-Z0-9_-]{12,128}$/, 'Valid X-Client-Id header is required.');
const shopSchema = z.object({
  shop: z.string().trim().min(1, 'Shop name is required.').max(120)
});

function readClientId(req) {
  const parsed = clientIdSchema.safeParse(req.headers['x-client-id']);
  if (!parsed.success) {
    throw new ValidationError('Valid X-Client-Id header is required.');
  }
  return parsed.data;
}

export function createAlertsRoutes({ db }) {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const clientId = readClientId(req);
      const rows = db.prepare(`
        SELECT shop_name
        FROM buyer_subscriptions
        WHERE client_id = ?
        ORDER BY created_at DESC
      `).all(clientId);
      res.json({ shops: rows.map((r) => r.shop_name) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const clientId = readClientId(req);
      const { shop } = shopSchema.parse(req.body || {});
      db.prepare(`
        INSERT OR IGNORE INTO buyer_subscriptions (client_id, shop_name, created_at)
        VALUES (?, ?, ?)
      `).run(clientId, shop, new Date().toISOString());
      const rows = db.prepare('SELECT shop_name FROM buyer_subscriptions WHERE client_id = ? ORDER BY created_at DESC').all(clientId);
      res.status(201).json({ shops: rows.map((r) => r.shop_name) });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/', (req, res, next) => {
    try {
      const clientId = readClientId(req);
      const { shop } = shopSchema.parse(req.body?.shop ? req.body : { shop: req.query.shop });
      db.prepare('DELETE FROM buyer_subscriptions WHERE client_id = ? AND shop_name = ?').run(clientId, shop);
      const rows = db.prepare('SELECT shop_name FROM buyer_subscriptions WHERE client_id = ? ORDER BY created_at DESC').all(clientId);
      res.json({ shops: rows.map((r) => r.shop_name) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
