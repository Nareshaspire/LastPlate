import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from '../src/config/env.mjs';

const config = loadConfig();
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const targetArg = process.argv[2];
const backupPath = resolve(targetArg || `${dirname(config.databasePath)}/backups/lastplate-${timestamp}.db`);

mkdirSync(dirname(backupPath), { recursive: true });

const sourceDb = new Database(config.databasePath, { readonly: true });
try {
  const escaped = backupPath.replace(/'/g, "''");
  sourceDb.exec(`VACUUM INTO '${escaped}'`);
} finally {
  sourceDb.close();
}

const verifyDb = new Database(backupPath, { readonly: true });
try {
  const integrity = verifyDb.prepare('PRAGMA integrity_check').get();
  if (integrity?.integrity_check !== 'ok') {
    throw new Error(`Backup integrity check failed: ${JSON.stringify(integrity)}`);
  }
  console.log(JSON.stringify({ ok: true, source: config.databasePath, backupPath, integrity: 'ok' }));
} finally {
  verifyDb.close();
}
