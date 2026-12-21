import { z } from 'zod';
import { loadConfig } from '../src/config/env.mjs';
import { createDatabase } from '../src/db/client.mjs';
import { runMigrations } from '../src/db/migrations.mjs';

const args = process.argv.slice(2);
const revoke = args.includes('--revoke');
const rawEmail = args.find((a) => !a.startsWith('--'));

const emailSchema = z.string().trim().email();
const parsed = emailSchema.safeParse(rawEmail);
if (!parsed.success) {
  console.error('Usage: npm run admin:promote -- [--revoke] <email>');
  process.exit(1);
}

const email = parsed.data.toLowerCase();
const nextRole = revoke ? 'user' : 'platform_admin';
const config = loadConfig();
const db = createDatabase(config.databasePath);

try {
  runMigrations(db);
  const user = db.prepare('SELECT id, email, platform_role FROM users WHERE email = ?').get(email);
  if (!user) {
    console.error(`User not found: ${email}`);
    process.exit(1);
  }

  db.prepare('UPDATE users SET platform_role = ? WHERE id = ?').run(nextRole, user.id);
  db.prepare(`
    INSERT INTO audit_logs (actor_email, action, resource_type, resource_id, metadata_json, created_at)
    VALUES ('cli:admin-promote', ?, 'user', ?, ?, ?)
  `).run(
    revoke ? 'admin.revoked' : 'admin.promoted',
    String(user.id),
    JSON.stringify({ email, previousRole: user.platform_role, nextRole }),
    new Date().toISOString()
  );

  console.log(JSON.stringify({ ok: true, email, previousRole: user.platform_role, platformRole: nextRole }));
} finally {
  db.close();
}
