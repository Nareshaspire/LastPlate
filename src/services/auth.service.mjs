import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AppError, AuthenticationError, ConflictError } from '../lib/errors.mjs';
import { slugify } from '../lib/validators.mjs';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('lastplate-timing-guard-dummy-password', 10);

export const signupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(100),
  address: z.string().trim().max(200).optional(),
  postalCode: z.string().trim().max(16).optional()
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(100)
});

export function createAuthService({ db, audit, metrics }) {
  async function signup(payload) {
    const data = signupSchema.parse(payload || {});
    const normalizedEmail = data.email.toLowerCase();

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      throw new ConflictError('An account with that email already exists.');
    }

    const passwordHash = await bcrypt.hash(data.password, 10);
    const now = new Date().toISOString();

    const created = db.transaction(() => {
      const userRes = db.prepare(`
        INSERT INTO users (name, email, password_hash, last_login_at, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(data.name, normalizedEmail, passwordHash, now, now);
      const userId = Number(userRes.lastInsertRowid);

      const slug = `${slugify(data.name, 44)}-${userId}`;
      const orgRes = db.prepare(`
        INSERT INTO organizations (name, slug, plan, created_at)
        VALUES (?, ?, 'enterprise', ?)
      `).run(data.name, slug, now);
      const organizationId = Number(orgRes.lastInsertRowid);

      const storeRes = db.prepare(`
        INSERT INTO stores (organization_id, name, address, postal_code, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        organizationId,
        `${data.name} — Main`,
        data.address || '12 King Street West',
        data.postalCode || '',
        now
      );
      const storeId = Number(storeRes.lastInsertRowid);

      db.prepare(`
        INSERT INTO organization_members (organization_id, user_id, role, status, created_at)
        VALUES (?, ?, 'owner', 'active', ?)
      `).run(organizationId, userId, now);

      return {
        user: { id: userId, name: data.name, email: normalizedEmail, platformRole: 'user' },
        organization: { id: organizationId, name: data.name, slug, role: 'owner', storeId }
      };
    })();

    audit.record({
      organizationId: created.organization.id,
      actorUserId: created.user.id,
      actorEmail: created.user.email,
      action: 'auth.signup',
      resourceType: 'user',
      resourceId: created.user.id,
      metadata: { organizationName: created.organization.name }
    });

    return created;
  }

  async function login(payload) {
    const data = loginSchema.parse(payload || {});
    const normalizedEmail = data.email.toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);

    if (!user) {
      // Equalize bcrypt work on unknown emails to reduce timing-based account enumeration.
      await bcrypt.compare(data.password, DUMMY_PASSWORD_HASH);
      metrics?.increment('authFailuresTotal');
      audit.record({
        actorEmail: normalizedEmail,
        action: 'auth.login_failed',
        resourceType: 'user',
        metadata: { reason: 'unknown_email' }
      });
      throw new AuthenticationError('Invalid email or password.');
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      metrics?.increment('authFailuresTotal');
      throw new AppError(
        `Account temporarily locked due to repeated failed sign-in attempts. Try again after ${new Date(user.locked_until).toLocaleTimeString()}.`,
        423,
        'ACCOUNT_LOCKED'
      );
    }

    const valid = await bcrypt.compare(data.password, user.password_hash);
    if (!valid) {
      metrics?.increment('authFailuresTotal');
      const nextAttempts = Number(user.failed_login_attempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      const lockedUntil = shouldLock
        ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString()
        : null;

      db.prepare('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?')
        .run(nextAttempts, lockedUntil, user.id);

      if (shouldLock) {
        metrics?.increment('authLockoutsTotal');
      }

      audit.record({
        actorUserId: user.id,
        actorEmail: user.email,
        action: shouldLock ? 'auth.login_locked' : 'auth.login_failed',
        resourceType: 'user',
        resourceId: user.id,
        metadata: { attempts: nextAttempts, lockedUntil }
      });

      if (shouldLock) {
        throw new AppError(
          `Account locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} failed sign-in attempts.`,
          423,
          'ACCOUNT_LOCKED'
        );
      }
      throw new AuthenticationError('Invalid email or password.');
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?')
      .run(now, user.id);

    const membership = db.prepare(`
      SELECT m.organization_id, m.role, o.name AS org_name
      FROM organization_members m
      JOIN organizations o ON o.id = m.organization_id
      WHERE m.user_id = ? AND m.status = 'active'
      ORDER BY m.id ASC
      LIMIT 1
    `).get(user.id);

    audit.record({
      organizationId: membership?.organization_id || null,
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'auth.login_succeeded',
      resourceType: 'user',
      resourceId: user.id,
      metadata: { role: membership?.role || null }
    });

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        platformRole: user.platform_role || 'user'
      },
      activeOrgId: membership?.organization_id || null
    };
  }

  return {
    signup,
    login
  };
}
