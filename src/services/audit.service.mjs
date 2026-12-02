import { requestContext } from '../lib/logger.mjs';

export function createAuditService({ db, logger }) {
  function record({
    organizationId = null,
    actorUserId = null,
    actorEmail = null,
    action,
    resourceType,
    resourceId = null,
    metadata = {}
  }) {
    const ctx = requestContext.getStore() || {};
    try {
      db.prepare(`
        INSERT INTO audit_logs (
          organization_id, actor_user_id, actor_email, action,
          resource_type, resource_id, request_id, ip_address, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        organizationId ?? ctx.organizationId ?? null,
        actorUserId ?? ctx.userId ?? null,
        actorEmail || null,
        action,
        resourceType,
        resourceId != null ? String(resourceId) : null,
        ctx.requestId || null,
        ctx.ip || null,
        JSON.stringify(metadata || {}),
        new Date().toISOString()
      );
    } catch (error) {
      logger.warn('audit_log_write_failed', { action, error });
    }
  }

  function listForOrganization(organizationId, { limit = 50, action = '' } = {}) {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const rows = action
      ? db.prepare(`
          SELECT * FROM audit_logs
          WHERE organization_id = ? AND action = ?
          ORDER BY id DESC
          LIMIT ?
        `).all(organizationId, action, safeLimit)
      : db.prepare(`
          SELECT * FROM audit_logs
          WHERE organization_id = ?
          ORDER BY id DESC
          LIMIT ?
        `).all(organizationId, safeLimit);

    return rows.map(formatAuditRow);
  }

  function listGlobal({ limit = 100 } = {}) {
    const safeLimit = Math.min(300, Math.max(1, Number(limit) || 100));
    return db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
      .all(safeLimit)
      .map(formatAuditRow);
  }

  return {
    record,
    listForOrganization,
    listGlobal
  };
}

function formatAuditRow(row) {
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata_json || '{}');
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    organizationId: row.organization_id,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    requestId: row.request_id,
    ipAddress: row.ip_address,
    metadata,
    createdAt: row.created_at
  };
}
