import { Router } from 'express';
import { z } from 'zod';
import { ForbiddenError } from '../lib/errors.mjs';

const switchOrgSchema = z.object({
  organizationId: z.coerce.number().int().min(1)
});

export function createAuthRoutes({ authService, authMiddleware, authLimiter }) {
  const router = Router();

  router.post('/signup', authLimiter, async (req, res, next) => {
    try {
      const created = await authService.signup(req.body);
      req.session.userId = created.user.id;
      req.session.userName = created.user.name;
      req.session.activeOrgId = created.organization.id;

      res.status(201).json({
        user: created.user,
        organization: created.organization
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', authLimiter, async (req, res, next) => {
    try {
      const result = await authService.login(req.body);
      req.session.userId = result.user.id;
      req.session.userName = result.user.name;
      req.session.activeOrgId = result.activeOrgId;

      res.json({
        user: result.user,
        activeOrgId: result.activeOrgId
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', (req, res) => {
    req.session.destroy(() => {
      res.json({ success: true });
    });
  });

  router.get('/me', authMiddleware.requireAuth, (req, res) => {
    res.json({
      user: req.auth.user,
      activeOrg: req.auth.activeOrg,
      memberships: req.auth.memberships,
      permissions: [...req.auth.permissions]
    });
  });

  router.post('/switch-org', authMiddleware.requireAuth, (req, res, next) => {
    try {
      const { organizationId } = switchOrgSchema.parse(req.body || {});
      const target = req.auth.memberships.find((m) => Number(m.organizationId) === organizationId);
      if (!target) {
        throw new ForbiddenError('You are not an active member of that organization.');
      }
      req.session.activeOrgId = target.organizationId;
      res.json({ activeOrg: target });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
