import { Router } from 'express';
import { parsePagination } from '../lib/validators.mjs';

export function createListingRoutes({ listingService, authMiddleware }) {
  const router = Router();

  router.get('/listings', (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      const items = listingService.listPublic({
        category: req.query.category,
        dietary: req.query.dietary,
        q: req.query.q,
        organizationId: req.query.orgId,
        storeId: req.query.storeId,
        limit,
        offset
      });
      res.json(items);
    } catch (error) {
      next(error);
    }
  });

  router.get('/listings/:id', (req, res, next) => {
    try {
      const listing = listingService.getById(req.params.id);
      res.json({ listing });
    } catch (error) {
      next(error);
    }
  });

  router.post('/listings', authMiddleware.requirePermission('listings:write'), (req, res, next) => {
    try {
      const listing = listingService.create(req.auth, req.body);
      res.setHeader('Location', `/api/listings/${listing.id}`);
      res.status(201).json({ listing });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/listings/:id', authMiddleware.requirePermission('listings:write'), (req, res, next) => {
    try {
      const listing = listingService.update(req.auth, req.params.id, req.body);
      res.json({ listing });
    } catch (error) {
      next(error);
    }
  });

  router.post('/listings/:id/repost', authMiddleware.requirePermission('listings:write'), (req, res, next) => {
    try {
      const listing = listingService.repost(req.auth, req.params.id, req.body);
      res.setHeader('Location', `/api/listings/${listing.id}`);
      res.status(201).json({ listing });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/listings/:id', authMiddleware.requirePermission('listings:write'), (req, res, next) => {
    try {
      listingService.remove(req.auth, req.params.id);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/seller/listings', authMiddleware.requirePermission('listings:read'), (req, res, next) => {
    try {
      const listings = listingService.listForOrganization(req.auth);
      res.json({ listings });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
