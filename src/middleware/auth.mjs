import { hashToken } from '../lib/crypto.mjs';
import { AuthenticationError, ForbiddenError } from '../lib/errors.mjs';

export const ROLE_PERMISSIONS = {
  owner: [
    'org:read',
    'org:write',
    'stores:manage',
    'members:manage',
    'listings:read',
    'listings:write',
    'orders:read',
    'orders:verify',
    'orders:manage',
    'analytics:read',
    'audit:read',
    'apikeys:manage',
    'webhooks:manage'
  ],
  manager: [
    'org:read',
    'stores:manage',
    'listings:read',
    'listings:write',
    'orders:read',
    'orders:verify',
    'orders:manage',
    'analytics:read',
    'audit:read'
  ],
  cashier: [
    'org:read',
    'listings:read',
    'orders:read',
    'orders:verify'
  ]
};

export function getPermissionsForRole(role) {
  return ROLE_PERMISSIONS[role] || [];
}

export function createAuthMiddleware({ db }) {
  function resolveAuth(req, _res, next) {
    try {
      const authHeader = req.headers.authorization;
      const headerApiKey = req.headers['x-api-key'];
      const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : null;
      const rawKey = bearerToken || (typeof headerApiKey === 'string' ? headerApiKey.trim() : null);

      if (rawKey && rawKey.startsWith('lp_live_')) {
        const keyHash = hashToken(rawKey);
        const keyRecord = db.prepare(`
          SELECT ak.*, o.name AS org_name, o.slug AS org_slug, o.plan AS org_plan, o.currency AS org_currency
          FROM api_keys ak
          JOIN organizations o ON o.id = ak.organization_id
          WHERE ak.key_hash = ? AND ak.revoked_at IS NULL
        `).get(keyHash);

        if (!keyRecord) {
          return next(new AuthenticationError('Invalid or revoked API key.'));
        }

        db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
          .run(new Date().toISOString(), keyRecord.id);

        let scopes = [];
        try {
          scopes = JSON.parse(keyRecord.scopes || '[]');
        } catch {
          scopes = [];
        }

        req.auth = {
          type: 'api_key',
          apiKeyId: keyRecord.id,
          user: {
            id: keyRecord.created_by_user_id || null,
            name: `${keyRecord.org_name} (API Key)`,
            email: `apikey+${keyRecord.key_prefix}@lastplate.local`,
            platformRole: 'user'
          },
          activeOrg: {
            id: keyRecord.organization_id,
            name: keyRecord.org_name,
            slug: keyRecord.org_slug,
            plan: keyRecord.org_plan,
            currency: keyRecord.org_currency || 'CAD',
            role: 'api_key',
            storeId: null
          },
          memberships: [],
          permissions: new Set(scopes)
        };

        if (req.ctx) {
          req.ctx.userId = req.auth.user.id;
          req.ctx.organizationId = keyRecord.organization_id;
        }
        return next();
      }

      if (req.session?.userId) {
        const user = db.prepare(`
          SELECT id, name, email, platform_role
          FROM users
          WHERE id = ?
        `).get(req.session.userId);

        if (!user) {
          req.session.destroy(() => {});
          return next();
        }

        const memberships = db.prepare(`
          SELECT m.id, m.organization_id, m.role, m.store_id, m.status,
                 o.name AS org_name, o.slug AS org_slug, o.plan AS org_plan, o.currency AS org_currency
          FROM organization_members m
          JOIN organizations o ON o.id = m.organization_id
          WHERE m.user_id = ? AND m.status = 'active'
          ORDER BY m.id ASC
        `).all(user.id);

        const requestedOrgId = Number(req.headers['x-organization-id'] || req.session.activeOrgId || 0);
        const activeMembership = memberships.find((m) => Number(m.organization_id) === requestedOrgId) || memberships[0] || null;
        const permissions = new Set(activeMembership ? getPermissionsForRole(activeMembership.role) : []);

        req.auth = {
          type: 'session',
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            platformRole: user.platform_role || 'user'
          },
          activeOrg: activeMembership
            ? {
                id: activeMembership.organization_id,
                name: activeMembership.org_name,
                slug: activeMembership.org_slug,
                plan: activeMembership.org_plan,
                currency: activeMembership.org_currency,
                role: activeMembership.role,
                storeId: activeMembership.store_id || null
              }
            : null,
          memberships: memberships.map((m) => ({
            organizationId: m.organization_id,
            name: m.org_name,
            slug: m.org_slug,
            plan: m.org_plan,
            role: m.role,
            storeId: m.store_id || null
          })),
          permissions
        };

        if (req.ctx) {
          req.ctx.userId = user.id;
          req.ctx.organizationId = req.auth.activeOrg?.id || null;
        }
      }

      return next();
    } catch (error) {
      return next(error);
    }
  }

  function requireAuth(req, _res, next) {
    if (!req.auth) {
      return next(new AuthenticationError());
    }
    return next();
  }

  function requirePermission(...requiredPermissions) {
    return (req, _res, next) => {
      if (!req.auth) return next(new AuthenticationError());
      if (!req.auth.activeOrg) return next(new ForbiddenError('No active organization membership found.'));
      const hasAll = requiredPermissions.every((perm) => req.auth.permissions.has(perm));
      if (!hasAll) {
        return next(new ForbiddenError(`Missing required permission: ${requiredPermissions.join(', ')}`));
      }
      return next();
    };
  }

  function requirePlatformAdmin(req, _res, next) {
    if (!req.auth) return next(new AuthenticationError());
    if (req.auth.user.platformRole !== 'platform_admin') {
      return next(new ForbiddenError('Platform administrator privileges required.'));
    }
    return next();
  }

  return {
    resolveAuth,
    requireAuth,
    requirePermission,
    requirePlatformAdmin
  };
}
