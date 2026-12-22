import { Router } from 'express';
import { z } from 'zod';
import { isValidClientId } from '../lib/validators.mjs';

const captureOrderSchema = z.object({
  orderId: z.union([z.string().trim().min(1).max(128), z.number().int().min(1)]).optional(),
  checkoutToken: z.string().trim().min(1, 'A valid checkout token is required to capture this order.').max(256)
});

function optionalClientId(req) {
  const raw = typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'].trim() : '';
  return isValidClientId(raw) ? raw : null;
}

export function createOrderRoutes({ orderService, authMiddleware, idempotency }) {
  const router = Router();

  router.get('/orders/mine', (req, res, next) => {
    try {
      const orders = orderService.listForBuyerClient(req.headers['x-client-id']);
      res.json({ orders });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders', idempotency, (req, res, next) => {
    try {
      const order = orderService.createDirectOrder(req.body, req.headers['idempotency-key'] || null, optionalClientId(req));
      res.setHeader('Location', `/api/orders/${order.id}`);
      res.status(201).json({ order });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/create', idempotency, async (req, res, next) => {
    try {
      const result = await orderService.initiateCheckout(req.body, req.headers['idempotency-key'] || null, optionalClientId(req));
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
      const orders = orderService.listForOrganization(req.auth);
      res.json({ orders });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/orders/:id/status', authMiddleware.requirePermission('orders:manage'), (req, res, next) => {
    try {
      const order = orderService.updateStatus(req.auth, req.params.id, req.body);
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
