import { z } from 'zod';
import { ValidationError } from '../lib/errors.mjs';
import { CLIENT_ID_PATTERN } from '../lib/validators.mjs';

const clientIdSchema = z.string().trim().regex(CLIENT_ID_PATTERN, 'Valid X-Client-Id header is required.');
const shopSchema = z.object({
  shop: z.string().trim().min(1, 'Shop name is required.').max(120)
});

export function createAlertsService({ db }) {
  function parseClientId(rawClientId) {
    const parsed = clientIdSchema.safeParse(rawClientId);
    if (!parsed.success) {
      throw new ValidationError('Valid X-Client-Id header is required.');
    }
    return parsed.data;
  }

  function listForClient(rawClientId) {
    const clientId = parseClientId(rawClientId);
    return db.prepare(`
      SELECT shop_name
      FROM buyer_subscriptions
      WHERE client_id = ?
      ORDER BY created_at DESC
    `).all(clientId).map((row) => row.shop_name);
  }

  function subscribe(rawClientId, payload) {
    const clientId = parseClientId(rawClientId);
    const { shop } = shopSchema.parse(payload || {});
    db.prepare(`
      INSERT OR IGNORE INTO buyer_subscriptions (client_id, shop_name, created_at)
      VALUES (?, ?, ?)
    `).run(clientId, shop, new Date().toISOString());
    return listForClient(clientId);
  }

  function unsubscribe(rawClientId, payload) {
    const clientId = parseClientId(rawClientId);
    const { shop } = shopSchema.parse(payload || {});
    db.prepare('DELETE FROM buyer_subscriptions WHERE client_id = ? AND shop_name = ?').run(clientId, shop);
    return listForClient(clientId);
  }

  return {
    listForClient,
    subscribe,
    unsubscribe
  };
}
