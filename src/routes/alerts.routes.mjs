import { Router } from 'express';

function resolveAlertsClientId(req, { createIfMissing = false } = {}) {
  if (typeof req.resolveGuestClientId === 'function') {
    return req.resolveGuestClientId({ createIfMissing, setCookie: true });
  }
  return req.headers['x-client-id'];
}

export function createAlertsRoutes({ alertsService }) {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const clientId = resolveAlertsClientId(req, { createIfMissing: false });
      res.json({ shops: alertsService.listForClient(clientId) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const clientId = resolveAlertsClientId(req, { createIfMissing: true });
      const shops = alertsService.subscribe(clientId, req.body);
      res.status(201).json({ shops });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/', (req, res, next) => {
    try {
      const clientId = resolveAlertsClientId(req, { createIfMissing: false });
      const payload = req.body?.shop ? req.body : { shop: req.query.shop };
      res.json({ shops: alertsService.unsubscribe(clientId, payload) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
