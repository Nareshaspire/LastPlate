import { z } from 'zod';
import { generatePickupCode, signCheckoutToken, verifyCheckoutToken } from '../lib/crypto.mjs';
import { BadGatewayError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.mjs';
import { isValidClientId } from '../lib/validators.mjs';

export const createOrderSchema = z.object({
  listingId: z.coerce.number().int().min(1),
  quantity: z.coerce.number().int().min(1).max(10),
  buyerName: z.string().trim().max(80).optional().default('Guest')
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(['ready', 'picked_up', 'cancelled'])
});

const ORDER_TRANSITIONS = {
  created: ['cancelled', 'expired'],
  reserved: ['ready', 'picked_up', 'cancelled'],
  paid: ['ready', 'picked_up', 'cancelled'],
  ready: ['picked_up', 'cancelled'],
  picked_up: [],
  cancelled: [],
  expired: []
};

function formatOrder(row) {
  const title = row.listing_title_snapshot || row.listing_title || row.title || null;
  return {
    id: row.id,
    listingId: row.listing_id,
    title,
    listingTitle: title,
    sellerId: row.seller_id,
    organizationId: row.organization_id ?? null,
    storeId: row.store_id ?? null,
    storeName: row.store_name || null,
    buyerName: row.buyer_name || 'Guest',
    quantity: Number(row.quantity || 0),
    total: Number(row.total || 0),
    status: row.status,
    pickupCode: row.pickup_code,
    pickupBy: row.pickup_by_snapshot || row.pickup_by || 'Today, 7:00 pm',
    address: row.address_snapshot || row.address || '',
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
    verifiedAt: row.verified_at || null,
    paypalOrderId: row.paypal_order_id || null
  };
}

export function createOrderService({ db, config, audit, webhooks, logger, metrics }) {
  const paypalBaseUrl = config.paypalEnv === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';

  async function paypalToken() {
    const credentials = Buffer.from(`${config.paypalClientId}:${config.paypalClientSecret}`).toString('base64');
    const response = await fetch(`${paypalBaseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${credentials}`,
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error_description || data.message || 'Could not connect to PayPal');
    }
    return data.access_token;
  }

  async function createPayPalOrder(order) {
    const token = await paypalToken();
    const response = await fetch(`${paypalBaseUrl}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          reference_id: String(order.listingId),
          description: String(order.title).slice(0, 127),
          amount: { currency_code: config.currency, value: order.total.toFixed(2) },
          custom_id: `${order.listingId}:${order.quantity}`
        }]
      })
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.message || data.details?.[0]?.description || 'Could not create PayPal order');
    }
    return data;
  }

  async function capturePayPalOrder(paypalOrderId) {
    const token = await paypalToken();
    const response = await fetch(`${paypalBaseUrl}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      }
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.message || data.details?.[0]?.description || 'Could not capture PayPal payment');
    }
    return data;
  }

  function joinedOrder(orderId) {
    return db.prepare(`
      SELECT o.*, l.title AS listing_title, l.pickup_by, l.address, s.name AS store_name
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(orderId);
  }

  function reserveInventory({ listingId, quantity, buyerName = 'Guest', buyerClientId = null, status = 'reserved', idempotencyKey = null, expiresAt = null }) {
    const pickupCode = generatePickupCode();
    const now = new Date().toISOString();

    return db.transaction(() => {
      const listing = db.prepare("SELECT * FROM listings WHERE id = ? AND status = 'active'").get(listingId);
      if (!listing) throw new NotFoundError('Listing not found.');

      const stockUpdate = db.prepare(`
        UPDATE listings
        SET quantity = quantity - ?, updated_at = ?
        WHERE id = ? AND status = 'active' AND quantity >= ?
      `).run(quantity, now, listingId, quantity);

      if (stockUpdate.changes !== 1) {
        throw new ConflictError('That bundle is no longer available in this quantity.');
      }

      const total = Number(listing.price) * quantity;
      const inserted = db.prepare(`
        INSERT INTO orders (
          listing_id, seller_id, organization_id, store_id, buyer_name, buyer_client_id,
          quantity, total, status, pickup_code,
          listing_title_snapshot, pickup_by_snapshot, address_snapshot,
          idempotency_key, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        listing.id,
        listing.seller_id,
        listing.organization_id || null,
        listing.store_id || null,
        buyerName || 'Guest',
        buyerClientId || null,
        quantity,
        total,
        status,
        pickupCode,
        listing.title,
        listing.pickup_by,
        listing.address,
        idempotencyKey,
        expiresAt,
        now,
        now
      );

      const orderRow = joinedOrder(Number(inserted.lastInsertRowid));
      return formatOrder(orderRow);
    })();
  }

  function releaseReservedStock(orderId, targetStatus = 'cancelled') {
    const now = new Date().toISOString();
    return db.transaction(() => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      if (!order || !['created', 'reserved'].includes(order.status)) return false;

      const changed = db.prepare(`
        UPDATE orders SET status = ?, updated_at = ?
        WHERE id = ? AND status IN ('created', 'reserved')
      `).run(targetStatus, now, orderId);

      if (changed.changes !== 1) return false;
      db.prepare('UPDATE listings SET quantity = quantity + ?, updated_at = ? WHERE id = ?')
        .run(order.quantity, now, order.listing_id);
      return true;
    })();
  }

  function createDirectOrder(payload, idempotencyKey = null, buyerClientId = null) {
    const input = createOrderSchema.parse(payload || {});
    const order = reserveInventory({
      listingId: input.listingId,
      quantity: input.quantity,
      buyerName: input.buyerName,
      buyerClientId,
      status: 'reserved',
      idempotencyKey
    });
    metrics?.increment('ordersCreated');
    audit.record({
      organizationId: order.organizationId,
      action: 'order.created',
      resourceType: 'order',
      resourceId: order.id,
      metadata: { listingId: order.listingId, quantity: order.quantity, total: order.total, mode: 'direct' }
    });
    webhooks.emit(order.organizationId, 'order.created', { order });
    return order;
  }

  async function initiateCheckout(payload, idempotencyKey = null, buyerClientId = null) {
    const input = createOrderSchema.parse({
      ...(payload || {}),
      buyerName: payload?.buyerName || 'Guest'
    });

    const initialStatus = config.paypalConfigured ? 'created' : 'reserved';
    const expiresAt = config.paypalConfigured
      ? new Date(Date.now() + config.orderReservationTtlMinutes * 60 * 1000).toISOString()
      : null;

    const reserved = reserveInventory({
      listingId: input.listingId,
      quantity: input.quantity,
      buyerName: input.buyerName,
      buyerClientId,
      status: initialStatus,
      idempotencyKey,
      expiresAt
    });
    metrics?.increment('ordersCreated');
    const checkoutToken = signCheckoutToken(config.sessionSecrets[0], reserved.id);

    if (!config.paypalConfigured) {
      audit.record({
        organizationId: reserved.organizationId,
        action: 'order.created',
        resourceType: 'order',
        resourceId: reserved.id,
        metadata: { listingId: reserved.listingId, quantity: reserved.quantity, mode: 'demo' }
      });
      webhooks.emit(reserved.organizationId, 'order.created', { order: reserved });
      return {
        id: String(reserved.id),
        demo: true,
        pickupCode: reserved.pickupCode,
        checkoutToken,
        order: reserved
      };
    }

    try {
      const paypalOrder = await createPayPalOrder(reserved);
      db.prepare("UPDATE orders SET paypal_order_id = ?, updated_at = ? WHERE id = ? AND status = 'created'")
        .run(paypalOrder.id, new Date().toISOString(), reserved.id);

      audit.record({
        organizationId: reserved.organizationId,
        action: 'order.checkout_initiated',
        resourceType: 'order',
        resourceId: reserved.id,
        metadata: { paypalOrderId: paypalOrder.id, quantity: reserved.quantity }
      });

      return {
        id: paypalOrder.id,
        demo: false,
        pickupCode: reserved.pickupCode,
        checkoutToken,
        order: { ...reserved, paypalOrderId: paypalOrder.id }
      };
    } catch (error) {
      releaseReservedStock(reserved.id, 'cancelled');
      logger.warn('paypal_order_create_failed', { orderId: reserved.id, error });
      throw new BadGatewayError('Payment checkout could not be started. The bundle has been returned to stock.');
    }
  }

  async function captureCheckout(rawOrderId, checkoutToken) {
    if (!checkoutToken) {
      throw new ValidationError('A valid checkout token is required to capture this order.');
    }
    const verifiedOrderId = verifyCheckoutToken(config.sessionSecrets, checkoutToken);
    if (!verifiedOrderId) {
      throw new ForbiddenError('Invalid checkout token.');
    }

    const order = db.prepare(`
      SELECT o.*, l.title AS listing_title, l.pickup_by, l.address, s.name AS store_name
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(verifiedOrderId);

    if (!order) throw new NotFoundError('Order not found. Please start checkout again.');

    if (rawOrderId != null && String(rawOrderId).trim() !== '') {
      const matchesPaypal = Boolean(order.paypal_order_id && String(rawOrderId) === order.paypal_order_id);
      const matchesDemo = !order.paypal_order_id && Number(rawOrderId) === verifiedOrderId;
      if (!matchesPaypal && !matchesDemo) {
        throw new ForbiddenError('Checkout token does not match this order.');
      }
    }

    if (order.status === 'paid' || order.status === 'picked_up' || (order.status === 'ready' && order.paypal_order_id)) {
      const formatted = formatOrder(order);
      return {
        status: 'COMPLETED',
        demo: !order.paypal_order_id,
        pickupCode: order.pickup_code,
        listing: formatted.title,
        order: formatted
      };
    }

    if (order.status === 'cancelled' || order.status === 'expired') {
      throw new ConflictError('This order is no longer active. Please start checkout again.');
    }

    if (order.paypal_order_id) {
      let captured;
      try {
        captured = await capturePayPalOrder(order.paypal_order_id);
      } catch (error) {
        logger.warn('paypal_capture_failed', { orderId: order.id, error });
        throw new BadGatewayError('Could not complete PayPal payment capture.');
      }

      if (captured.status !== 'COMPLETED') {
        throw new ConflictError('PayPal has not completed this payment.');
      }

      const now = new Date().toISOString();
      const changed = db.prepare("UPDATE orders SET status = 'paid', expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'created'")
        .run(now, order.id);

      if (changed.changes !== 1) {
        throw new ConflictError('Order is no longer active or has already been captured.');
      }

      const finalOrder = formatOrder(joinedOrder(order.id));
      if (!['paid', 'ready', 'picked_up'].includes(finalOrder.status)) {
        throw new ConflictError('Order is no longer active.');
      }

      metrics?.increment('ordersPaid');
      audit.record({
        organizationId: finalOrder.organizationId,
        action: 'order.paid',
        resourceType: 'order',
        resourceId: finalOrder.id,
        metadata: { paypalOrderId: order.paypal_order_id, total: finalOrder.total }
      });
      webhooks.emit(finalOrder.organizationId, 'order.paid', { order: finalOrder });

      return {
        status: 'COMPLETED',
        demo: false,
        pickupCode: finalOrder.pickupCode,
        listing: finalOrder.title,
        order: finalOrder
      };
    }

    if (order.status !== 'reserved') {
      throw new ConflictError('This demo reservation is no longer active.');
    }

    const formatted = formatOrder(order);
    return {
      status: 'COMPLETED',
      demo: true,
      pickupCode: order.pickup_code,
      listing: formatted.title,
      order: formatted
    };
  }

  function listForOrganization(auth) {
    const orgId = auth.activeOrg.id;
    const storeScope = auth.activeOrg.storeId;
    const rows = storeScope
      ? db.prepare(`
          SELECT o.*, l.title AS listing_title, l.pickup_by, l.address, s.name AS store_name
          FROM orders o
          JOIN listings l ON l.id = o.listing_id
          LEFT JOIN stores s ON s.id = o.store_id
          WHERE COALESCE(o.organization_id, l.organization_id) = ?
            AND COALESCE(o.store_id, l.store_id) = ?
            AND o.status != 'created'
          ORDER BY o.created_at DESC
        `).all(orgId, storeScope)
      : db.prepare(`
          SELECT o.*, l.title AS listing_title, l.pickup_by, l.address, s.name AS store_name
          FROM orders o
          JOIN listings l ON l.id = o.listing_id
          LEFT JOIN stores s ON s.id = o.store_id
          WHERE COALESCE(o.organization_id, l.organization_id) = ?
            AND o.status != 'created'
          ORDER BY o.created_at DESC
        `).all(orgId);

    return rows.map(formatOrder);
  }

  function updateStatus(auth, orderId, payload) {
    const { status: nextStatus } = updateOrderStatusSchema.parse(payload || {});
    const id = Number(orderId);

    const order = db.prepare(`
      SELECT o.*, l.organization_id AS listing_org_id, l.store_id AS listing_store_id, l.title AS listing_title
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      WHERE o.id = ?
    `).get(id);

    if (!order) throw new NotFoundError('Order not found.');

    const orderOrgId = order.organization_id ?? order.listing_org_id;
    const orderStoreId = order.store_id ?? order.listing_store_id;

    if (Number(orderOrgId) !== Number(auth.activeOrg.id)) {
      throw new ForbiddenError('You can only update orders for your organization.');
    }
    if (auth.activeOrg.storeId && orderStoreId && Number(orderStoreId) !== Number(auth.activeOrg.storeId)) {
      throw new ForbiddenError('Your role is scoped to a different store location.');
    }

    if (!ORDER_TRANSITIONS[order.status]?.includes(nextStatus)) {
      throw new ConflictError(`Cannot change an order from ${order.status} to ${nextStatus}.`);
    }

    const now = new Date().toISOString();
    const updated = db.transaction(() => {
      const verifiedBy = nextStatus === 'picked_up' ? auth.user.id : order.verified_by_user_id;
      const verifiedAt = nextStatus === 'picked_up' ? now : order.verified_at;
      const changed = db.prepare(`
        UPDATE orders
        SET status = ?, verified_by_user_id = ?, verified_at = ?, updated_at = ?
        WHERE id = ? AND status = ?
      `).run(nextStatus, verifiedBy, verifiedAt, now, order.id, order.status);

      if (changed.changes !== 1) return null;
      if (nextStatus === 'cancelled') {
        db.prepare('UPDATE listings SET quantity = quantity + ?, updated_at = ? WHERE id = ?')
          .run(order.quantity, now, order.listing_id);
      }
      return joinedOrder(order.id);
    })();

    if (!updated) throw new ConflictError('Order status changed. Refresh and try again.');

    if (nextStatus === 'picked_up') metrics?.increment('ordersPickedUp');
    if (nextStatus === 'cancelled') metrics?.increment('ordersCancelled');

    const formatted = formatOrder(updated);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: `order.${nextStatus}`,
      resourceType: 'order',
      resourceId: formatted.id,
      metadata: { previousStatus: order.status, nextStatus, pickupCode: formatted.pickupCode }
    });
    webhooks.emit(auth.activeOrg.id, `order.${nextStatus}`, { order: formatted });
    return formatted;
  }

  function verifyPickupCode(auth, rawPickupCode) {
    const pickupCode = String(rawPickupCode || '').trim().toUpperCase();
    if (!pickupCode) throw new ValidationError('Enter a pickup code to verify.');

    const order = db.prepare(`
      SELECT o.*, l.organization_id AS listing_org_id, l.store_id AS listing_store_id, l.title AS listing_title, l.pickup_by, l.address
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      WHERE COALESCE(o.organization_id, l.organization_id) = ?
        AND UPPER(o.pickup_code) = ?
    `).get(auth.activeOrg.id, pickupCode);

    if (!order) {
      throw new NotFoundError(`No active order found with pickup code "${pickupCode}" for your shop.`);
    }

    const orderStoreId = order.store_id ?? order.listing_store_id;
    if (auth.activeOrg.storeId && orderStoreId && Number(orderStoreId) !== Number(auth.activeOrg.storeId)) {
      throw new ForbiddenError('This pickup pass belongs to a different store location.');
    }

    if (!['reserved', 'paid', 'ready'].includes(order.status)) {
      throw new ConflictError(
        order.status === 'picked_up'
          ? `Pickup code ${pickupCode} was already collected.`
          : `Order ${pickupCode} is ${order.status}.`
      );
    }

    const now = new Date().toISOString();
    const changed = db.prepare(`
      UPDATE orders
      SET status = 'picked_up', verified_by_user_id = ?, verified_at = ?, updated_at = ?
      WHERE id = ? AND status = ?
    `).run(auth.user.id, now, now, order.id, order.status);

    if (changed.changes !== 1) {
      throw new ConflictError('Order status changed. Refresh and try again.');
    }

    metrics?.increment('ordersPickedUp');
    const updated = formatOrder(joinedOrder(order.id));
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'order.verified_pickup',
      resourceType: 'order',
      resourceId: updated.id,
      metadata: { pickupCode, quantity: updated.quantity }
    });
    webhooks.emit(auth.activeOrg.id, 'order.picked_up', { order: updated });

    return {
      success: true,
      message: `Verified! Hand over ${updated.quantity} bundle(s) of "${updated.title}".`,
      order: updated
    };
  }

  function expireStaleOrders() {
    const now = new Date().toISOString();
    const stale = db.prepare(`
      SELECT id, organization_id, listing_id, quantity
      FROM orders
      WHERE status = 'created' AND expires_at IS NOT NULL AND expires_at <= ?
    `).all(now);

    let expiredCount = 0;
    for (const row of stale) {
      if (releaseReservedStock(row.id, 'expired')) {
        expiredCount += 1;
        metrics?.increment('ordersExpired');
        audit.record({
          organizationId: row.organization_id,
          action: 'order.expired',
          resourceType: 'order',
          resourceId: row.id,
          metadata: { listingId: row.listing_id, quantityRestored: row.quantity }
        });
      }
    }
    return expiredCount;
  }

  function listForBuyerClient(rawClientId) {
    const clientId = String(rawClientId || '').trim();
    if (!isValidClientId(clientId)) {
      throw new ValidationError('Valid X-Client-Id header is required.');
    }
    const rows = db.prepare(`
      SELECT o.*, l.title AS listing_title, l.pickup_by, l.address,
             COALESCE(org.name, u.name) AS shop_name, s.name AS store_name
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      JOIN users u ON u.id = o.seller_id
      LEFT JOIN organizations org ON org.id = o.organization_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.buyer_client_id = ? AND o.status != 'created'
      ORDER BY o.created_at DESC
      LIMIT 30
    `).all(clientId);

    return rows.map((row) => ({
      ...formatOrder(row),
      shop: row.shop_name || row.store_name || 'Local shop',
      demo: !row.paypal_order_id
    }));
  }

  return {
    createDirectOrder,
    initiateCheckout,
    captureCheckout,
    listForBuyerClient,
    listForOrganization,
    updateStatus,
    verifyPickupCode,
    expireStaleOrders
  };
}
