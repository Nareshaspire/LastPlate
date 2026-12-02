import { Router } from 'express';

export function createOrderRoutes({ orderService, authMiddleware, idempotency }) {
  const router = Router();

  router.post('/orders', idempotency, (req, res, next) => {
    try {
      const order = orderService.createDirectOrder(req.body, req.headers['idempotency-key'] || null);
      res.status(201).json({ order });
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/create', idempotency, async (req, res, next) => {
    try {
      const result = await orderService.initiateCheckout(req.body, req.headers['idempotency-key'] || null);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/orders/capture', idempotency, async (req, res, next) => {
    try {
      const result = await orderService.captureCheckout(req.body?.orderId);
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
