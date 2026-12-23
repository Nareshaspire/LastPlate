import { z } from 'zod';
import { generatePickupCode, signCheckoutToken, verifyCheckoutToken } from '../lib/crypto.mjs';
import { AppError, AuthenticationError, BadGatewayError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.mjs';
import { isValidClientId } from '../lib/validators.mjs';

export const createOrderSchema = z.object({
  listingId: z.coerce.number().int().min(1),
  quantity: z.coerce.number().int().min(1).max(10),
  buyerName: z.string().trim().max(80).optional().default('Guest')
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(['ready', 'picked_up', 'cancelled'])
});

export const rateOrderSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().trim().max(240).optional()
});

const ORDER_TRANSITIONS = {
  created: ['capturing', 'cancelled', 'expired'],
  capturing: ['paid', 'created', 'manual_review', 'cancelled'],
  reserved: ['ready', 'picked_up', 'cancelled'],
  paid: ['ready', 'picked_up', 'refund_pending', 'cancelled'],
  refund_pending: ['cancelled', 'paid'],
  ready: ['picked_up', 'cancelled'],
  manual_review: ['cancelled'],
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

function formatBuyerOrder(row) {
  const title = row.listing_title_snapshot || row.listing_title || row.title || null;
  return {
    id: row.id,
    listingId: row.listing_id,
    title,
    listingTitle: title,
    shop: row.shop_name || row.store_name || 'Local shop',
    storeName: row.store_name || null,
    quantity: Number(row.quantity || 0),
    total: Number(row.total || 0),
    status: row.status,
    pickupCode: row.pickup_code,
    pickupBy: row.pickup_by_snapshot || row.pickup_by || 'Today, 7:00 pm',
    address: row.address_snapshot || row.address || '',
    demo: !row.paypal_order_id,
    rating: row.buyer_rating != null ? Number(row.buyer_rating) : null,
    createdAt: row.created_at,
    verifiedAt: row.verified_at || null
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

  async function createPayPalOrder(order, requestId = null) {
    const token = await paypalToken();
    const response = await fetch(`${paypalBaseUrl}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': requestId || `lp-create-${order.id}`
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          reference_id: String(order.listingId),
          description: String(order.title).slice(0, 127),
          amount: { currency_code: config.currency, value: order.total.toFixed(2) },
          custom_id: String(order.id)
        }]
      })
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.message || data.details?.[0]?.description || 'Could not create PayPal order');
    }
    return data;
  }

  async function capturePayPalOrder(paypalOrderId, requestId = null) {
    const token = await paypalToken();
    const response = await fetch(`${paypalBaseUrl}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': requestId || `lp-capture-${paypalOrderId}`
      }
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.message || data.details?.[0]?.description || 'Could not capture PayPal payment');
    }
    return data;
  }

  function extractPayPalCapture(paypalResponse) {
    const capture = paypalResponse?.purchase_units?.[0]?.payments?.captures?.[0];
    if (capture) return capture;
    if (paypalResponse?.amount && paypalResponse?.id) return paypalResponse;
    return null;
  }

  function assertCapturedAmountMatches(capture, order) {
    if (!capture?.amount) return;
    const expectedCurrency = String(config.currency || '').toUpperCase();
    const capturedCurrency = String(capture.amount.currency_code || '').toUpperCase();
    const capturedValue = Number(capture.amount.value);
    const expectedValue = Number(order.total);
    if (!capturedCurrency || capturedCurrency !== expectedCurrency) {
      throw new ConflictError(`Captured currency (${capturedCurrency || 'unknown'}) does not match expected ${expectedCurrency}.`);
    }
    if (!Number.isFinite(capturedValue) || Math.abs(capturedValue - expectedValue) > 0.005) {
      throw new ConflictError(`Captured amount (${capture.amount.value}) does not match expected order total (${expectedValue.toFixed(2)}).`);
    }
  }

  async function refundPayPalOrder(paypalOrderId, orderTotal, requestId = null) {
    const token = await paypalToken();
    const lookupRes = await fetch(`${paypalBaseUrl}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    const lookupData = await lookupRes.json();
    if (!lookupRes.ok) {
      throw new Error(lookupData.message || 'Could not retrieve PayPal capture for refund.');
    }
    const capture = extractPayPalCapture(lookupData);
    if (!capture?.id) {
      throw new Error('No PayPal capture ID found to refund.');
    }
    const refundRes = await fetch(`${paypalBaseUrl}/v2/payments/captures/${encodeURIComponent(capture.id)}/refund`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': requestId || `lp-refund-${paypalOrderId}`
      },
      body: JSON.stringify({
        amount: { currency_code: config.currency, value: Number(orderTotal).toFixed(2) }
      })
    });
    const refundData = await refundRes.json();
    if (!refundRes.ok) {
      throw new Error(refundData.message || refundData.details?.[0]?.description || 'Could not refund PayPal payment.');
    }
    return refundData;
  }

  async function verifyPayPalWebhookSignature(headers, eventBody) {
    const token = await paypalToken();
    const response = await fetch(`${paypalBaseUrl}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        auth_algo: headers['paypal-auth-algo'],
        cert_url: headers['paypal-cert-url'],
        transmission_id: headers['paypal-transmission-id'],
        transmission_sig: headers['paypal-transmission-sig'],
        transmission_time: headers['paypal-transmission-time'],
        webhook_id: config.paypalWebhookId,
        webhook_event: eventBody
      })
    });
    const data = await response.json();
    return response.ok && data.verification_status === 'SUCCESS';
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
      // Lock order into 'capturing' so the TTL expiry sweep cannot restore stock mid-capture.
      const lockTime = new Date().toISOString();
      const locked = db.prepare("UPDATE orders SET status = 'capturing', updated_at = ? WHERE id = ? AND status = 'created'")
        .run(lockTime, order.id);

      if (locked.changes !== 1) {
        const current = joinedOrder(order.id);
        if (current && ['paid', 'ready', 'picked_up'].includes(current.status)) {
          const formattedCurrent = formatOrder(current);
          return {
            status: 'COMPLETED',
            demo: false,
            pickupCode: formattedCurrent.pickupCode,
            listing: formattedCurrent.title,
            order: formattedCurrent
          };
        }
        if (current?.status === 'capturing') {
          throw new ConflictError('Payment capture is already in progress. Please wait a moment.');
        }
        throw new ConflictError('Order is no longer active or has already been captured.');
      }

      let captured;
      try {
        captured = await capturePayPalOrder(order.paypal_order_id, `lp-capture-${order.id}`);
      } catch (error) {
        db.prepare("UPDATE orders SET status = 'created', updated_at = ? WHERE id = ? AND status = 'capturing'")
          .run(new Date().toISOString(), order.id);
        logger.warn('paypal_capture_failed', { orderId: order.id, error });
        throw new BadGatewayError('Could not complete PayPal payment capture.');
      }

      if (captured.status !== 'COMPLETED') {
        db.prepare("UPDATE orders SET status = 'created', updated_at = ? WHERE id = ? AND status = 'capturing'")
          .run(new Date().toISOString(), order.id);
        throw new ConflictError('PayPal has not completed this payment.');
      }

      try {
        assertCapturedAmountMatches(extractPayPalCapture(captured), order);
      } catch (mismatchError) {
        // Never leave settled funds in 'created' where TTL would restore stock; flag for manual review/refund.
        db.prepare("UPDATE orders SET status = 'manual_review', expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'capturing'")
          .run(new Date().toISOString(), order.id);
        audit.record({
          organizationId: order.organization_id,
          action: 'order.amount_mismatch',
          resourceType: 'order',
          resourceId: order.id,
          metadata: { paypalOrderId: order.paypal_order_id, error: mismatchError.message }
        });
        throw mismatchError;
      }

      const now = new Date().toISOString();
      const changed = db.prepare("UPDATE orders SET status = 'paid', expires_at = NULL, updated_at = ? WHERE id = ? AND status IN ('created', 'capturing')")
        .run(now, order.id);

      if (changed.changes !== 1) {
        const current = joinedOrder(order.id);
        if (current && ['paid', 'ready', 'picked_up'].includes(current.status)) {
          const formattedCurrent = formatOrder(current);
          return {
            status: 'COMPLETED',
            demo: false,
            pickupCode: formattedCurrent.pickupCode,
            listing: formattedCurrent.title,
            order: formattedCurrent
          };
        }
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

  function listForOrganization(auth, { limit = 50, offset = 0, status = null } = {}) {
    const orgId = auth.activeOrg.id;
    const storeScope = auth.activeOrg.storeId;
    const conditions = ['COALESCE(o.organization_id, l.organization_id) = ?'];
    const params = [orgId];

    if (storeScope) {
      conditions.push('COALESCE(o.store_id, l.store_id) = ?');
      params.push(storeScope);
    }

    if (status && status !== 'all') {
      const normalized = String(status).trim().toLowerCase();
      if (!Object.hasOwn(ORDER_TRANSITIONS, normalized)) {
        throw new ValidationError(`Invalid order status filter: ${normalized}`);
      }
      conditions.push('o.status = ?');
      params.push(normalized);
    } else {
      conditions.push("o.status != 'created'");
    }

    params.push(limit, offset);
    const rows = db.prepare(`
      SELECT o.*, l.title AS listing_title, l.pickup_by, l.address, s.name AS store_name
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY o.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params);

    return rows.map(formatOrder);
  }

  async function updateStatus(auth, orderId, payload) {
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

    let refundId = null;
    let lockedForRefund = false;
    const lockNow = new Date().toISOString();
    if (nextStatus === 'cancelled' && order.paypal_order_id && order.status === 'paid') {
      if (!config.paypalConfigured) {
        throw new ConflictError('Paid PayPal orders cannot be cancelled without PayPal refund credentials configured.');
      }
      // Lock order into 'refund_pending' BEFORE calling PayPal so counter verification cannot race and hand over food.
      const refundLock = db.prepare("UPDATE orders SET status = 'refund_pending', updated_at = ? WHERE id = ? AND status = 'paid'")
        .run(lockNow, order.id);
      if (refundLock.changes !== 1) {
        throw new ConflictError('Order status changed. Refresh and try again.');
      }
      lockedForRefund = true;
      try {
        const refund = await refundPayPalOrder(order.paypal_order_id, order.total, `lp-refund-${order.id}`);
        refundId = refund?.id || null;
      } catch (error) {
        db.prepare("UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'refund_pending'")
          .run(new Date().toISOString(), order.id);
        logger.warn('paypal_refund_failed', { orderId: order.id, error });
        throw new BadGatewayError('Could not refund the PayPal payment. Order was not cancelled.');
      }
    }

    const expectedCurrentStatus = lockedForRefund ? 'refund_pending' : order.status;
    const now = new Date().toISOString();
    const updated = db.transaction(() => {
      const verifiedBy = nextStatus === 'picked_up' ? auth.user.id : order.verified_by_user_id;
      const verifiedAt = nextStatus === 'picked_up' ? now : order.verified_at;
      const changed = db.prepare(`
        UPDATE orders
        SET status = ?, verified_by_user_id = ?, verified_at = ?, updated_at = ?
        WHERE id = ? AND status = ?
      `).run(nextStatus, verifiedBy, verifiedAt, now, order.id, expectedCurrentStatus);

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
      metadata: { previousStatus: order.status, nextStatus, pickupCode: formatted.pickupCode, ...(refundId ? { refundId } : {}) }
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
             COALESCE(org.name, u.name) AS shop_name, s.name AS store_name,
             r.rating AS buyer_rating
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      JOIN users u ON u.id = o.seller_id
      LEFT JOIN organizations org ON org.id = o.organization_id
      LEFT JOIN stores s ON s.id = o.store_id
      LEFT JOIN order_ratings r ON r.order_id = o.id
      WHERE o.buyer_client_id = ? AND o.status != 'created'
      ORDER BY o.created_at DESC
      LIMIT 30
    `).all(clientId);

    return rows.map((row) => formatBuyerOrder(row));
  }

  function getOrderById(rawOrderId, { auth = null, rawClientId = '' } = {}) {
    const orderId = Number(rawOrderId);
    if (!Number.isInteger(orderId) || orderId < 1) {
      throw new ValidationError('Valid order ID is required.');
    }

    const row = db.prepare(`
      SELECT o.*, l.title AS listing_title, l.pickup_by, l.address,
             COALESCE(org.name, u.name) AS shop_name, s.name AS store_name
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      JOIN users u ON u.id = o.seller_id
      LEFT JOIN organizations org ON org.id = o.organization_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(orderId);
    if (!row) throw new NotFoundError('Order not found.');

    const clientId = String(rawClientId || '').trim();
    const isBuyerOwner = isValidClientId(clientId) && row.buyer_client_id && row.buyer_client_id === clientId;
    const isOrgMember = Boolean(
      auth?.activeOrg &&
      auth.permissions?.has('orders:read') &&
      Number(row.organization_id) === Number(auth.activeOrg.id) &&
      (!auth.activeOrg.storeId || !row.store_id || Number(row.store_id) === Number(auth.activeOrg.storeId))
    );

    if (isOrgMember) return formatOrder(row);
    if (isBuyerOwner) return formatBuyerOrder(row);
    if (!auth && !isValidClientId(clientId)) {
      throw new AuthenticationError('Authentication or valid X-Client-Id header is required.');
    }
    throw new ForbiddenError('You do not have access to this order.');
  }

  async function handlePayPalWebhook({ headers = {}, body = {} } = {}) {
    if (!config.paypalConfigured || !config.paypalWebhookId) {
      throw new AppError('PayPal webhook reconciliation is not configured.', 503, 'WEBHOOK_NOT_CONFIGURED');
    }
    const verified = await verifyPayPalWebhookSignature(headers, body);
    if (!verified) {
      throw new AuthenticationError('Invalid PayPal webhook signature.');
    }

    const eventType = String(body.event_type || '');
    if (eventType !== 'PAYMENT.CAPTURE.COMPLETED') {
      return { handled: false, eventType };
    }

    const resource = body.resource || {};
    const paypalOrderId = resource?.supplementary_data?.related_ids?.order_id || null;
    const customOrderId = Number.isInteger(Number(resource?.custom_id)) && Number(resource.custom_id) >= 1
      ? Number(resource.custom_id)
      : null;

    let order = paypalOrderId
      ? db.prepare('SELECT * FROM orders WHERE paypal_order_id = ?').get(String(paypalOrderId))
      : null;
    if (!order && customOrderId) {
      // Crash-recovery path: PayPal returned order ID externally before local UPDATE wrote paypal_order_id.
      order = db.prepare('SELECT * FROM orders WHERE id = ? AND paypal_order_id IS NULL').get(customOrderId);
    }
    if (!order) {
      return { handled: false, eventType, reason: paypalOrderId || customOrderId ? 'order_not_found' : 'missing_order_id' };
    }

    if (order.status === 'paid' || order.status === 'ready' || order.status === 'picked_up') {
      return { handled: true, alreadyReconciled: true, orderId: order.id };
    }

    assertCapturedAmountMatches(resource, order);

    const now = new Date().toISOString();
    const resolvedPaypalId = order.paypal_order_id || (paypalOrderId ? String(paypalOrderId) : null);
    const changed = db.prepare(`
      UPDATE orders
      SET status = 'paid', paypal_order_id = COALESCE(paypal_order_id, ?), expires_at = NULL, updated_at = ?
      WHERE id = ? AND status IN ('created', 'capturing')
    `).run(resolvedPaypalId, now, order.id);

    if (changed.changes !== 1) {
      return { handled: false, eventType, reason: 'status_not_created', status: order.status };
    }

    const finalOrder = formatOrder(joinedOrder(order.id));
    metrics?.increment('ordersPaid');
    audit.record({
      organizationId: finalOrder.organizationId,
      action: 'order.paid',
      resourceType: 'order',
      resourceId: finalOrder.id,
      metadata: { paypalOrderId: order.paypal_order_id, total: finalOrder.total, source: 'paypal_webhook' }
    });
    webhooks.emit(finalOrder.organizationId, 'order.paid', { order: finalOrder });
    return { handled: true, orderId: finalOrder.id, status: finalOrder.status };
  }

  function rateOrder(rawOrderId, rawClientId, payload) {
    const orderId = Number(rawOrderId);
    if (!Number.isInteger(orderId) || orderId < 1) {
      throw new ValidationError('Valid order ID is required.');
    }
    const clientId = String(rawClientId || '').trim();
    if (!isValidClientId(clientId)) {
      throw new AuthenticationError('Valid buyer identity is required to rate a pickup.');
    }
    const data = rateOrderSchema.parse(payload || {});
    const order = db.prepare('SELECT id, organization_id, listing_id, buyer_client_id, status FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new NotFoundError('Order not found.');
    if (!order.buyer_client_id || order.buyer_client_id !== clientId) {
      throw new ForbiddenError('You can only rate your own completed pickup orders.');
    }
    if (order.status !== 'picked_up') {
      throw new ConflictError('Only completed (picked_up) orders can be rated.');
    }

    const existing = db.prepare('SELECT id FROM order_ratings WHERE order_id = ?').get(orderId);
    if (existing) {
      throw new ConflictError('This pickup order has already been rated.');
    }

    const now = new Date().toISOString();
    try {
      db.prepare(`
        INSERT INTO order_ratings (order_id, organization_id, listing_id, buyer_client_id, rating, comment, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(orderId, order.organization_id, order.listing_id, clientId, data.rating, data.comment || null, now);
    } catch (error) {
      if (String(error?.code || '').includes('SQLITE_CONSTRAINT')) {
        throw new ConflictError('This pickup order has already been rated.');
      }
      throw error;
    }

    audit.record({
      organizationId: order.organization_id,
      action: 'order.rated',
      resourceType: 'order',
      resourceId: orderId,
      metadata: { rating: data.rating }
    });
    return { orderId, rating: data.rating, comment: data.comment || null, createdAt: now };
  }

  return {
    createDirectOrder,
    initiateCheckout,
    captureCheckout,
    handlePayPalWebhook,
    getOrderById,
    rateOrder,
    listForBuyerClient,
    listForOrganization,
    updateStatus,
    verifyPickupCode,
    expireStaleOrders
  };
}
