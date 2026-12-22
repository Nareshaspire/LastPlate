import { Router } from 'express';
import { z } from 'zod';
import { ForbiddenError } from '../lib/errors.mjs';

const switchOrgSchema = z.object({
  organizationId: z.coerce.number().int().min(1)
});

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

export function createAuthRoutes({ authService, authMiddleware, authLimiter, config = {} }) {
  const cookieName = config.sessionCookieName || 'connect.sid';
  const secureCookie = Boolean(config.isProduction);
  const router = Router();

  router.post('/signup', authLimiter, async (req, res, next) => {
    try {
      const created = await authService.signup(req.body);
      await regenerateSession(req);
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
      await regenerateSession(req);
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
      res.clearCookie(cookieName, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie });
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
