import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { encryptSecret, generateApiKey, generateWebhookSecret } from '../lib/crypto.mjs';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.mjs';
import { assertSafeWebhookUrl } from '../lib/url-guard.mjs';
import { ROLE_PERMISSIONS } from '../middleware/auth.mjs';

const ALLOWED_API_KEY_SCOPES = new Set(Object.values(ROLE_PERMISSIONS).flat());

const createStoreSchema = z.object({
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(3).max(200),
  postalCode: z.string().trim().max(16).optional().default(''),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  defaultPickupBy: z.string().trim().min(3).max(60).optional().default('Today, 7:00 pm')
});

const updateStoreSchema = createStoreSchema.partial().extend({
  status: z.enum(['active', 'inactive']).optional()
});

const addMemberSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(100).optional(),
  role: z.enum(['owner', 'manager', 'cashier']).default('cashier'),
  storeId: z.coerce.number().int().min(1).nullable().optional()
});

const updateMemberSchema = z.object({
  role: z.enum(['owner', 'manager', 'cashier']).optional(),
  storeId: z.coerce.number().int().min(1).nullable().optional(),
  status: z.enum(['active', 'disabled']).optional()
});

const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(80),
  scopes: z.array(z.string().trim().refine((scope) => ALLOWED_API_KEY_SCOPES.has(scope), {
    message: 'Invalid API key scope.'
  })).min(1).max(ALLOWED_API_KEY_SCOPES.size).default([
    'listings:read',
    'listings:write',
    'orders:read',
    'orders:verify'
  ])
});

const createWebhookSchema = z.object({
  url: z.string().trim().url(),
  events: z.array(z.string().trim().min(2).max(50)).min(1).default([
    'order.created',
    'order.paid',
    'order.picked_up',
    'order.cancelled'
  ])
});

export function createOrgService({ db, audit, config = {} }) {
  const isProduction = Boolean(config.isProduction);
  const encryptionKey = config.webhookEncryptionKeys?.[0] || config.sessionSecrets?.[0] || 'webhook-v1:lastplate-dev-session-secret-change-me';

  function countOtherActiveOwners(organizationId, excludeMemberId) {
    return Number(db.prepare(`
      SELECT COUNT(*) AS count
      FROM organization_members
      WHERE organization_id = ? AND role = 'owner' AND status = 'active' AND id != ?
    `).get(organizationId, excludeMemberId)?.count || 0);
  }
  function getOrganizationSummary(auth) {
    const org = db.prepare('SELECT id, name, slug, plan, currency, created_at FROM organizations WHERE id = ?')
      .get(auth.activeOrg.id);
    if (!org) throw new NotFoundError('Organization not found.');

    const stores = listStores(auth.activeOrg.id);
    return {
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        plan: org.plan,
        currency: org.currency,
        createdAt: org.created_at
      },
      role: auth.activeOrg.role,
      storeId: auth.activeOrg.storeId,
      permissions: [...auth.permissions],
      stores
    };
  }

  function listStores(organizationId) {
    return db.prepare(`
      SELECT id, organization_id, name, address, postal_code, lat, lng, timezone, default_pickup_by, status, created_at
      FROM stores
      WHERE organization_id = ?
      ORDER BY id ASC
    `).all(organizationId).map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      name: row.name,
      address: row.address,
      postalCode: row.postal_code,
      lat: row.lat,
      lng: row.lng,
      timezone: row.timezone,
      defaultPickupBy: row.default_pickup_by,
      status: row.status,
      createdAt: row.created_at
    }));
  }

  function createStore(auth, payload) {
    const data = createStoreSchema.parse(payload || {});
    const now = new Date().toISOString();
    const res = db.prepare(`
      INSERT INTO stores (organization_id, name, address, postal_code, lat, lng, default_pickup_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      auth.activeOrg.id,
      data.name,
      data.address,
      data.postalCode,
      data.lat ?? null,
      data.lng ?? null,
      data.defaultPickupBy,
      now
    );

    const storeId = Number(res.lastInsertRowid);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'store.created',
      resourceType: 'store',
      resourceId: storeId,
      metadata: { name: data.name, address: data.address }
    });

    return listStores(auth.activeOrg.id).find((s) => s.id === storeId);
  }

  function updateStore(auth, storeId, payload) {
    const id = Number(storeId);
    const existing = db.prepare('SELECT * FROM stores WHERE id = ? AND organization_id = ?').get(id, auth.activeOrg.id);
    if (!existing) throw new NotFoundError('Store not found.');

    const data = updateStoreSchema.parse(payload || {});
    const patch = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.address !== undefined) patch.address = data.address;
    if (data.postalCode !== undefined) patch.postal_code = data.postalCode;
    if (data.lat !== undefined) patch.lat = data.lat;
    if (data.lng !== undefined) patch.lng = data.lng;
    if (data.defaultPickupBy !== undefined) patch.default_pickup_by = data.defaultPickupBy;
    if (data.status !== undefined) patch.status = data.status;

    const entries = Object.entries(patch);
    if (!entries.length) throw new ValidationError('No store fields to update.');
    const setSql = entries.map(([k]) => `${k} = ?`).join(', ');
    db.prepare(`UPDATE stores SET ${setSql} WHERE id = ?`).run(...entries.map(([, v]) => v), id);

    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'store.updated',
      resourceType: 'store',
      resourceId: id,
      metadata: { fields: Object.keys(data) }
    });

    return listStores(auth.activeOrg.id).find((s) => s.id === id);
  }

  function listMembers(organizationId) {
    return db.prepare(`
      SELECT m.id, m.organization_id, m.user_id, m.role, m.store_id, m.status, m.created_at,
             u.name, u.email, u.last_login_at, s.name AS store_name
      FROM organization_members m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN stores s ON s.id = m.store_id
      WHERE m.organization_id = ?
      ORDER BY m.id ASC
    `).all(organizationId).map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      userId: row.user_id,
      name: row.name,
      email: row.email,
      role: row.role,
      storeId: row.store_id || null,
      storeName: row.store_name || 'All locations',
      status: row.status,
      lastLoginAt: row.last_login_at || null,
      createdAt: row.created_at
    }));
  }

  async function addMember(auth, payload) {
    const data = addMemberSchema.parse(payload || {});
    const normalizedEmail = data.email.toLowerCase();

    if (data.storeId) {
      const store = db.prepare('SELECT id FROM stores WHERE id = ? AND organization_id = ?').get(data.storeId, auth.activeOrg.id);
      if (!store) throw new ValidationError('Selected store does not belong to this organization.');
    }

    const now = new Date().toISOString();
    let user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(normalizedEmail);
    if (!user) {
      if (!data.password) {
        throw new ValidationError('Provide an initial password (min 8 characters) for new team members.');
      }
      const passwordHash = await bcrypt.hash(data.password, 10);
      const userRes = db.prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(data.name, normalizedEmail, passwordHash, now);
      user = { id: Number(userRes.lastInsertRowid), name: data.name, email: normalizedEmail };
    }

    const existingMember = db.prepare('SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ?')
      .get(auth.activeOrg.id, user.id);
    if (existingMember) {
      throw new ConflictError('That user is already a member of this organization.');
    }

    const res = db.prepare(`
      INSERT INTO organization_members (organization_id, user_id, role, store_id, status, created_at)
      VALUES (?, ?, ?, ?, 'active', ?)
    `).run(auth.activeOrg.id, user.id, data.role, data.storeId ?? null, now);

    const memberId = Number(res.lastInsertRowid);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'member.added',
      resourceType: 'organization_member',
      resourceId: memberId,
      metadata: { memberEmail: normalizedEmail, role: data.role, storeId: data.storeId ?? null }
    });

    return listMembers(auth.activeOrg.id).find((m) => m.id === memberId);
  }

  function updateMember(auth, memberId, payload) {
    const id = Number(memberId);
    const existing = db.prepare('SELECT * FROM organization_members WHERE id = ? AND organization_id = ?')
      .get(id, auth.activeOrg.id);
    if (!existing) throw new NotFoundError('Team member not found.');

    const data = updateMemberSchema.parse(payload || {});
    if (Number(existing.user_id) === Number(auth.user.id) && (data.status === 'disabled' || (data.role && data.role !== 'owner'))) {
      throw new ForbiddenError('You cannot downgrade or disable your own owner membership.');
    }

    if (data.storeId) {
      const store = db.prepare('SELECT id FROM stores WHERE id = ? AND organization_id = ?').get(data.storeId, auth.activeOrg.id);
      if (!store) throw new ValidationError('Selected store does not belong to this organization.');
    }

    const patch = {};
    if (data.role !== undefined) patch.role = data.role;
    if (data.storeId !== undefined) patch.store_id = data.storeId;
    if (data.status !== undefined) patch.status = data.status;

    const entries = Object.entries(patch);
    if (!entries.length) throw new ValidationError('No membership fields to update.');

    const setSql = entries.map(([k]) => `${k} = ?`).join(', ');
    db.transaction(() => {
      const losingOwner = existing.role === 'owner'
        && existing.status === 'active'
        && ((data.role !== undefined && data.role !== 'owner') || data.status === 'disabled');
      if (losingOwner && countOtherActiveOwners(auth.activeOrg.id, id) === 0) {
        throw new ConflictError('Cannot demote or disable the last active owner of the organization.');
      }
      db.prepare(`UPDATE organization_members SET ${setSql} WHERE id = ?`).run(...entries.map(([, v]) => v), id);
    })();

    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'member.updated',
      resourceType: 'organization_member',
      resourceId: id,
      metadata: patch
    });

    return listMembers(auth.activeOrg.id).find((m) => m.id === id);
  }

  function removeMember(auth, memberId) {
    const id = Number(memberId);
    const existing = db.prepare('SELECT * FROM organization_members WHERE id = ? AND organization_id = ?')
      .get(id, auth.activeOrg.id);
    if (!existing) throw new NotFoundError('Team member not found.');
    if (Number(existing.user_id) === Number(auth.user.id)) {
      throw new ForbiddenError('You cannot remove your own active membership.');
    }

    db.transaction(() => {
      if (existing.role === 'owner' && existing.status === 'active' && countOtherActiveOwners(auth.activeOrg.id, id) === 0) {
        throw new ConflictError('Cannot remove the last active owner of the organization.');
      }
      db.prepare('DELETE FROM organization_members WHERE id = ?').run(id);
    })();
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'member.removed',
      resourceType: 'organization_member',
      resourceId: id
    });
    return { success: true };
  }

  function listApiKeys(organizationId) {
    return db.prepare(`
      SELECT id, organization_id, name, key_prefix, scopes, last_used_at, revoked_at, created_at
      FROM api_keys
      WHERE organization_id = ?
      ORDER BY id DESC
    `).all(organizationId).map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.key_prefix,
      scopes: JSON.parse(row.scopes || '[]'),
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
      active: !row.revoked_at,
      createdAt: row.created_at
    }));
  }

  function createApiKey(auth, payload) {
    const data = createApiKeySchema.parse(payload || {});
    const scopes = [...new Set(data.scopes)];
    const { raw, prefix, hash } = generateApiKey();
    const now = new Date().toISOString();

    const res = db.prepare(`
      INSERT INTO api_keys (organization_id, name, key_prefix, key_hash, scopes, created_by_user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(auth.activeOrg.id, data.name, prefix, hash, JSON.stringify(scopes), auth.user.id, now);

    const id = Number(res.lastInsertRowid);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'apikey.created',
      resourceType: 'api_key',
      resourceId: id,
      metadata: { name: data.name, prefix, scopes }
    });

    return {
      apiKey: listApiKeys(auth.activeOrg.id).find((k) => k.id === id),
      secret: raw
    };
  }

  function revokeApiKey(auth, keyId) {
    const id = Number(keyId);
    const existing = db.prepare('SELECT id, name, revoked_at FROM api_keys WHERE id = ? AND organization_id = ?')
      .get(id, auth.activeOrg.id);
    if (!existing) throw new NotFoundError('API key not found.');

    db.prepare('UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
      .run(new Date().toISOString(), id);

    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'apikey.revoked',
      resourceType: 'api_key',
      resourceId: id,
      metadata: { name: existing.name }
    });
    return { success: true };
  }

  function listWebhooks(organizationId) {
    return db.prepare(`
      SELECT id, organization_id, url, events, active, created_at
      FROM webhooks
      WHERE organization_id = ?
      ORDER BY id DESC
    `).all(organizationId).map((row) => ({
      id: row.id,
      url: row.url,
      events: JSON.parse(row.events || '[]'),
      active: Boolean(row.active),
      createdAt: row.created_at
    }));
  }

  function createWebhook(auth, payload) {
    const data = createWebhookSchema.parse(payload || {});
    assertSafeWebhookUrl(data.url, { isProduction });
    const secret = generateWebhookSecret();
    const encryptedSecret = encryptSecret(secret, encryptionKey);
    const now = new Date().toISOString();

    const res = db.prepare(`
      INSERT INTO webhooks (organization_id, url, secret, events, active, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `).run(auth.activeOrg.id, data.url, encryptedSecret, JSON.stringify(data.events), now);

    const id = Number(res.lastInsertRowid);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'webhook.created',
      resourceType: 'webhook',
      resourceId: id,
      metadata: { url: data.url, events: data.events }
    });

    return {
      webhook: listWebhooks(auth.activeOrg.id).find((w) => w.id === id),
      signingSecret: secret
    };
  }

  function deleteWebhook(auth, webhookId) {
    const id = Number(webhookId);
    const existing = db.prepare('SELECT id, url FROM webhooks WHERE id = ? AND organization_id = ?').get(id, auth.activeOrg.id);
    if (!existing) throw new NotFoundError('Webhook not found.');

    db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'webhook.deleted',
      resourceType: 'webhook',
      resourceId: id,
      metadata: { url: existing.url }
    });
    return { success: true };
  }

  return {
    getOrganizationSummary,
    listStores,
    createStore,
    updateStore,
    listMembers,
    addMember,
    updateMember,
    removeMember,
    listApiKeys,
    createApiKey,
    revokeApiKey,
    listWebhooks,
    createWebhook,
    deleteWebhook
  };
}
