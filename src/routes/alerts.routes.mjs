import { Router } from 'express';

export function createAlertsRoutes({ alertsService }) {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      res.json({ shops: alertsService.listForClient(req.headers['x-client-id']) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const shops = alertsService.subscribe(req.headers['x-client-id'], req.body);
      res.status(201).json({ shops });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/', (req, res, next) => {
    try {
      const payload = req.body?.shop ? req.body : { shop: req.query.shop };
      res.json({ shops: alertsService.unsubscribe(req.headers['x-client-id'], payload) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
