import { Router } from 'express';

export function createOrgRoutes({ orgService, analyticsService, auditService, webhookService, authMiddleware }) {
  const router = Router();

  router.get('/', authMiddleware.requirePermission('org:read'), (req, res, next) => {
    try {
      res.json(orgService.getOrganizationSummary(req.auth));
    } catch (error) {
      next(error);
    }
  });

  router.get('/stores', authMiddleware.requirePermission('org:read'), (req, res, next) => {
    try {
      res.json({ stores: orgService.listStores(req.auth.activeOrg.id) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/stores', authMiddleware.requirePermission('stores:manage'), (req, res, next) => {
    try {
      const store = orgService.createStore(req.auth, req.body);
      res.setHeader('Location', `/api/org/stores/${store.id}`);
      res.status(201).json({ store });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/stores/:id', authMiddleware.requirePermission('stores:manage'), (req, res, next) => {
    try {
      const store = orgService.updateStore(req.auth, req.params.id, req.body);
      res.json({ store });
    } catch (error) {
      next(error);
    }
  });

  router.get('/members', authMiddleware.requirePermission('members:manage'), (req, res, next) => {
    try {
      res.json({ members: orgService.listMembers(req.auth.activeOrg.id) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/members', authMiddleware.requirePermission('members:manage'), async (req, res, next) => {
    try {
      const member = await orgService.addMember(req.auth, req.body);
      res.setHeader('Location', `/api/org/members/${member.id}`);
      res.status(201).json({ member });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/members/:id', authMiddleware.requirePermission('members:manage'), (req, res, next) => {
    try {
      const member = orgService.updateMember(req.auth, req.params.id, req.body);
      res.json({ member });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/members/:id', authMiddleware.requirePermission('members:manage'), (req, res, next) => {
    try {
      res.json(orgService.removeMember(req.auth, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.get('/analytics', authMiddleware.requirePermission('analytics:read'), (req, res, next) => {
    try {
      res.json({ analytics: analyticsService.getOrganizationAnalytics(req.auth.activeOrg.id) });
    } catch (error) {
      next(error);
    }
  });

  router.get('/orders/export', authMiddleware.requirePermission('orders:read'), (req, res, next) => {
    try {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="lastplate-orders-${req.auth.activeOrg.slug}.csv"`);
      analyticsService.streamOrdersCsv(req.auth.activeOrg.id, (chunk) => res.write(chunk));
      res.end();
    } catch (error) {
      if (!res.headersSent) next(error);
      else res.end();
    }
  });

  router.get('/audit-logs', authMiddleware.requirePermission('audit:read'), (req, res, next) => {
    try {
      const logs = auditService.listForOrganization(req.auth.activeOrg.id, {
        limit: req.query.limit,
        action: req.query.action
      });
      res.json({ logs });
    } catch (error) {
      next(error);
    }
  });

  router.get('/api-keys', authMiddleware.requirePermission('apikeys:manage'), (req, res, next) => {
    try {
      res.json({ apiKeys: orgService.listApiKeys(req.auth.activeOrg.id) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/api-keys', authMiddleware.requirePermission('apikeys:manage'), (req, res, next) => {
    try {
      const created = orgService.createApiKey(req.auth, req.body);
      res.setHeader('Location', `/api/org/api-keys/${created.apiKey.id}`);
      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/api-keys/:id', authMiddleware.requirePermission('apikeys:manage'), (req, res, next) => {
    try {
      res.json(orgService.revokeApiKey(req.auth, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.get('/webhooks', authMiddleware.requirePermission('webhooks:manage'), (req, res, next) => {
    try {
      res.json({ webhooks: orgService.listWebhooks(req.auth.activeOrg.id) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/webhooks', authMiddleware.requirePermission('webhooks:manage'), (req, res, next) => {
    try {
      const created = orgService.createWebhook(req.auth, req.body);
      res.setHeader('Location', `/api/org/webhooks/${created.webhook.id}`);
      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/webhooks/:id', authMiddleware.requirePermission('webhooks:manage'), (req, res, next) => {
    try {
      res.json(orgService.deleteWebhook(req.auth, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.get('/webhooks/:id/deliveries', authMiddleware.requirePermission('webhooks:manage'), (req, res, next) => {
    try {
      const deliveries = webhookService.listDeliveries(req.auth.activeOrg.id, req.params.id, { limit: req.query.limit });
      res.json({ deliveries });
    } catch (error) {
      next(error);
    }
  });

  router.post('/webhooks/:id/deliveries/:deliveryId/retry', authMiddleware.requirePermission('webhooks:manage'), async (req, res, next) => {
    try {
      const delivery = await webhookService.retryDelivery(req.auth.activeOrg.id, req.params.id, req.params.deliveryId);
      res.json({ delivery });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
