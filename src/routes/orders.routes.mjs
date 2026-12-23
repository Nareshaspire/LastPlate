import { Router } from 'express';
import { z } from 'zod';
import { isValidClientId, parsePagination } from '../lib/validators.mjs';

const captureOrderSchema = z.object({
  orderId: z.union([z.string().trim().min(1).max(128), z.number().int().min(1)]).optional(),
  checkoutToken: z.string().trim().min(1, 'A valid checkout token is required to capture this order.').max(256)
});

function optionalClientId(req, { createIfMissing = false } = {}) {
  if (typeof req.resolveGuestClientId === 'function') {
    return req.resolveGuestClientId({ createIfMissing, setCookie: true });
  }
  const raw = typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'].trim() : '';
  return isValidClientId(raw) ? raw : null;
}

export function createOrderRoutes({ orderService, authMiddleware, idempotency }) {
  const router = Router();

  router.get('/orders/mine', (req, res, next) => {
    try {
      const clientId = optionalClientId(req, { createIfMissing: false });
      const orders = orderService.listForBuyerClient(clientId);
      res.json({ orders });
    } catch (error) {
      next(error);
    }
  });

  router.get('/orders/:id', (req, res, next) => {
    try {
      const guestId = req.auth?.activeOrg
        ? null
        : optionalClientId(req, { createIfMissing: false });
      const order = orderService.getOrderById(req.params.id, {
        auth: req.auth || null,
        rawClientId: guestId || ''
      });
      res.json({ order });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/:id/rating', (req, res, next) => {
    try {
      const clientId = optionalClientId(req, { createIfMissing: false });
      const rating = orderService.rateOrder(req.params.id, clientId, req.body);
      res.status(201).json({ rating });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders', idempotency, (req, res, next) => {
    try {
      const order = orderService.createDirectOrder(req.body, req.headers['idempotency-key'] || null, optionalClientId(req, { createIfMissing: true }));
      res.setHeader('Location', `/api/orders/${order.id}`);
      res.status(201).json({ order });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/create', idempotency, async (req, res, next) => {
    try {
      const result = await orderService.initiateCheckout(req.body, req.headers['idempotency-key'] || null, optionalClientId(req, { createIfMissing: true }));
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/capture', idempotency, async (req, res, next) => {
    try {
      const payload = captureOrderSchema.parse(req.body || {});
      const result = await orderService.captureCheckout(payload.orderId, payload.checkoutToken);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/seller/orders', authMiddleware.requirePermission('orders:read'), (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      const orders = orderService.listForOrganization(req.auth, {
        limit,
        offset,
        status: req.query.status || null
      });
      res.json({ orders });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/orders/:id/status', authMiddleware.requirePermission('orders:manage'), async (req, res, next) => {
    try {
      const order = await orderService.updateStatus(req.auth, req.params.id, req.body);
      res.json({
        order: {
          id: order.id,
          status: order.status,
          listingTitle: order.listingTitle
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/payments/webhook', async (req, res, next) => {
    try {
      const result = await orderService.handlePayPalWebhook({ headers: req.headers, body: req.body });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/seller/orders/verify', authMiddleware.requirePermission('orders:verify'), (req, res, next) => {
    try {
      const result = orderService.verifyPickupCode(req.auth, req.body?.pickupCode);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
