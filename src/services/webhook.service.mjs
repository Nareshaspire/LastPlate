import { decryptSecret, signWebhookPayload } from '../lib/crypto.mjs';
import { assertResolvableSafeWebhookUrl } from '../lib/url-guard.mjs';

export function createWebhookService({ db, config = {}, logger, metrics }) {
  const isProduction = Boolean(config.isProduction);
  const encryptionKeys = config.webhookEncryptionKeys?.length
    ? config.webhookEncryptionKeys
    : (config.sessionSecrets?.length ? config.sessionSecrets : ['webhook-v1:lastplate-dev-session-secret-change-me']);

  async function emit(organizationId, eventType, data) {
    if (!organizationId) return;
    const hooks = db.prepare(`
      SELECT * FROM webhooks
      WHERE organization_id = ? AND active = 1
    `).all(organizationId);

    if (!hooks.length) return;

    const timestamp = Math.floor(Date.now() / 1000).toString();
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
      Promise.resolve().then(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          await assertResolvableSafeWebhookUrl(hook.url, { isProduction });
          const signingSecret = decryptSecret(hook.secret, encryptionKeys);
          const signature = signWebhookPayload(signingSecret, timestamp, rawBody);

          const response = await fetch(hook.url, {
            method: 'POST',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              'x-lastplate-event': eventType,
              'x-lastplate-timestamp': timestamp,
              'x-lastplate-signature': `t=${timestamp},v1=${signature}`
            },
            body: rawBody,
            signal: controller.signal
          });
          const bodyText = await response.text().catch(() => '');
          db.prepare(`
            INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status_code, response_body, delivered_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(hook.id, eventType, rawBody, response.status, bodyText.slice(0, 500), new Date().toISOString());

          if (!response.ok) {
            metrics?.increment('webhookFailuresTotal');
          }
        } catch (error) {
          metrics?.increment('webhookFailuresTotal');
          logger.warn('webhook_delivery_failed', { webhookId: hook.id, eventType, error });
          try {
            db.prepare(`
              INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, error, delivered_at)
              VALUES (?, ?, ?, ?, ?)
            `).run(hook.id, eventType, rawBody, String(error.message || 'Delivery failed').slice(0, 300), new Date().toISOString());
          } catch {
            // Ignore logging error if DB closed during shutdown
          }
        } finally {
          clearTimeout(timer);
        }
      });
    }
  }

  return { emit };
}
