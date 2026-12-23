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

  function findOrgByName(shopName) {
    return db.prepare('SELECT id, name FROM organizations WHERE LOWER(name) = LOWER(?) LIMIT 1').get(shopName) || null;
  }

  function listForClient(rawClientId) {
    const clientId = parseClientId(rawClientId);
    return db.prepare(`
      SELECT COALESCE(o.name, bs.shop_name) AS shop_name
      FROM buyer_subscriptions bs
      LEFT JOIN organizations o ON o.id = bs.organization_id
      WHERE bs.client_id = ?
      ORDER BY bs.created_at DESC
    `).all(clientId).map((row) => row.shop_name);
  }

  function subscribe(rawClientId, payload) {
    const clientId = parseClientId(rawClientId);
    const { shop } = shopSchema.parse(payload || {});
    const org = findOrgByName(shop);
    const existing = org
      ? db.prepare('SELECT id FROM buyer_subscriptions WHERE client_id = ? AND organization_id = ? LIMIT 1').get(clientId, org.id)
      : null;
    if (!existing) {
      db.prepare(`
        INSERT OR IGNORE INTO buyer_subscriptions (client_id, shop_name, organization_id, created_at)
        VALUES (?, ?, ?, ?)
      `).run(clientId, org?.name || shop, org?.id || null, new Date().toISOString());
    }
    return listForClient(clientId);
  }

  function unsubscribe(rawClientId, payload) {
    const clientId = parseClientId(rawClientId);
    const { shop } = shopSchema.parse(payload || {});
    const org = findOrgByName(shop);
    if (org) {
      db.prepare('DELETE FROM buyer_subscriptions WHERE client_id = ? AND (organization_id = ? OR LOWER(shop_name) = LOWER(?))')
        .run(clientId, org.id, shop);
    } else {
      db.prepare('DELETE FROM buyer_subscriptions WHERE client_id = ? AND LOWER(shop_name) = LOWER(?)').run(clientId, shop);
    }
    return listForClient(clientId);
  }

  return {
    listForClient,
    subscribe,
    unsubscribe
  };
}
