import { decryptSecret, signWebhookPayload } from '../lib/crypto.mjs';
import { NotFoundError } from '../lib/errors.mjs';
import { pinnedWebhookPost, resolveSafeWebhookTarget } from '../lib/url-guard.mjs';

const NATIVE_FETCH = globalThis.fetch;

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 30_000;

function formatDelivery(row) {
  return {
    id: row.id,
    webhookId: row.webhook_id,
    eventType: row.event_type,
    status: row.status || (row.error ? 'dead' : 'delivered'),
    attempt: Number(row.attempt || 1),
    statusCode: row.status_code ?? null,
    responseBody: row.response_body || null,
    error: row.error || null,
    nextRetryAt: row.next_retry_at || null,
    deliveredAt: row.delivered_at
  };
}

export function createWebhookService({ db, config = {}, logger, metrics, lookupImpl, transport = null }) {
  const isProduction = Boolean(config.isProduction);
  const configuredKeys = config.webhookEncryptionKeys?.length
    ? config.webhookEncryptionKeys
    : (config.sessionSecrets?.length ? config.sessionSecrets : null);
  if (isProduction && !configuredKeys) {
    throw new Error('Webhook encryption key or session secret must be configured in production.');
  }
  const encryptionKeys = configuredKeys || ['webhook-v1:lastplate-dev-session-secret-change-me'];

  function computeNextRetry(attempt) {
    if (attempt >= MAX_ATTEMPTS) return { status: 'dead', nextRetryAt: null };
    const delayMs = BASE_BACKOFF_MS * (2 ** (attempt - 1));
    return { status: 'retrying', nextRetryAt: new Date(Date.now() + delayMs).toISOString() };
  }

  async function deliverOnce({ hook, deliveryId = null, eventType, rawBody, attempt = 1 }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const now = new Date().toISOString();
    const timestamp = Math.floor(Date.now() / 1000).toString();

    let statusCode = null;
    let responseBody = null;
    let errorMessage = null;
    let status = 'delivered';
    let nextRetryAt = null;

    try {
      const target = await resolveSafeWebhookTarget(hook.url, { isProduction, lookupImpl });
      const signingSecret = decryptSecret(hook.secret, encryptionKeys);
      const signature = signWebhookPayload(signingSecret, timestamp, rawBody);
      const requestHeaders = {
        'content-type': 'application/json',
        'x-lastplate-event': eventType,
        'x-lastplate-timestamp': timestamp,
        'x-lastplate-signature': `t=${timestamp},v1=${signature}`,
        'x-lastplate-attempt': String(attempt)
      };

      let response;
      if (transport) {
        response = await transport({
          url: target.url,
          pinnedIp: target.pinnedIp,
          family: target.family,
          headers: requestHeaders,
          body: rawBody,
          signal: controller.signal
        });
      } else if (globalThis.fetch !== NATIVE_FETCH) {
        response = await globalThis.fetch(hook.url, {
          method: 'POST',
          redirect: 'error',
          headers: requestHeaders,
          body: rawBody,
          signal: controller.signal
        });
      } else {
        response = await pinnedWebhookPost({
          url: target.url,
          pinnedIp: target.pinnedIp,
          family: target.family,
          headers: requestHeaders,
          body: rawBody,
          signal: controller.signal
        });
      }
      statusCode = response.status;
      responseBody = (await response.text().catch(() => '')).slice(0, 500);
      if (!response.ok) {
        metrics?.increment('webhookFailuresTotal');
        const next = computeNextRetry(attempt);
        status = next.status;
        nextRetryAt = next.nextRetryAt;
        errorMessage = `HTTP ${response.status}`;
      }
    } catch (error) {
      metrics?.increment('webhookFailuresTotal');
      logger.warn('webhook_delivery_failed', { webhookId: hook.id, eventType, attempt, error });
      errorMessage = String(error.message || 'Delivery failed').slice(0, 300);
      const next = computeNextRetry(attempt);
      status = next.status;
      nextRetryAt = next.nextRetryAt;
    } finally {
      clearTimeout(timer);
    }

    try {
      if (deliveryId) {
        db.prepare(`
          UPDATE webhook_deliveries
          SET status_code = ?, response_body = ?, error = ?, attempt = ?, status = ?, next_retry_at = ?, delivered_at = ?
          WHERE id = ?
        `).run(statusCode, responseBody, errorMessage, attempt, status, nextRetryAt, now, deliveryId);
        return formatDelivery(db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(deliveryId));
      }
      const res = db.prepare(`
        INSERT INTO webhook_deliveries (
          webhook_id, event_type, payload_json, status_code, response_body, error, attempt, status, next_retry_at, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(hook.id, eventType, rawBody, statusCode, responseBody, errorMessage, attempt, status, nextRetryAt, now);
      return formatDelivery(db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(Number(res.lastInsertRowid)));
    } catch {
      // Ignore logging error if DB closed during shutdown
      return null;
    }
  }

  async function emit(organizationId, eventType, data) {
    if (!organizationId) return;
    const hooks = db.prepare(`
      SELECT * FROM webhooks
      WHERE organization_id = ? AND active = 1
    `).all(organizationId);

    if (!hooks.length) return;

    const payload = {
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      type: eventType,
      organizationId,
      createdAt: new Date().toISOString(),
      data
    };
    const rawBody = JSON.stringify(payload);

    for (const hook of hooks) {
      let subscribedEvents = [];
      try {
        subscribedEvents = JSON.parse(hook.events || '[]');
      } catch {
        subscribedEvents = [];
      }
      if (subscribedEvents.length && !subscribedEvents.includes('*') && !subscribedEvents.includes(eventType)) {
        continue;
      }

      metrics?.increment('webhookDeliveriesTotal');

      // Fire-and-forget asynchronous delivery so user requests never block on slow webhook receivers
      Promise.resolve().then(() => deliverOnce({ hook, eventType, rawBody, attempt: 1 }));
    }
  }

  function listDeliveries(organizationId, webhookId, { limit = 50 } = {}) {
    const id = Number(webhookId);
    const hook = db.prepare('SELECT id FROM webhooks WHERE id = ? AND organization_id = ?').get(id, organizationId);
    if (!hook) throw new NotFoundError('Webhook not found.');

    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    return db.prepare(`
      SELECT * FROM webhook_deliveries
      WHERE webhook_id = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(id, safeLimit).map(formatDelivery);
  }

  async function retryDelivery(organizationId, webhookId, deliveryId) {
    const hook = db.prepare('SELECT * FROM webhooks WHERE id = ? AND organization_id = ?').get(Number(webhookId), organizationId);
    if (!hook) throw new NotFoundError('Webhook not found.');

    const row = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ?').get(Number(deliveryId), hook.id);
    if (!row) throw new NotFoundError('Webhook delivery not found.');

    metrics?.increment('webhookDeliveriesTotal');
    return deliverOnce({
      hook,
      deliveryId: row.id,
      eventType: row.event_type,
      rawBody: row.payload_json,
      attempt: Number(row.attempt || 1) + 1
    });
  }

  async function processPendingRetries() {
    const now = new Date().toISOString();
    const due = db.prepare(`
      SELECT d.*, w.url, w.secret, w.active
      FROM webhook_deliveries d
      JOIN webhooks w ON w.id = d.webhook_id
      WHERE d.status = 'retrying' AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= ? AND w.active = 1
      ORDER BY d.next_retry_at ASC
      LIMIT 25
    `).all(now);

    let processed = 0;
    for (const row of due) {
      await deliverOnce({
        hook: { id: row.webhook_id, url: row.url, secret: row.secret },
        deliveryId: row.id,
        eventType: row.event_type,
        rawBody: row.payload_json,
        attempt: Number(row.attempt || 1) + 1
      });
      processed += 1;
    }
    return processed;
  }

  return {
    emit,
    listDeliveries,
    retryDelivery,
    processPendingRetries
  };
}
