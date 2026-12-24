import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

function loadLocalEnvFile() {
  try {
    const localEnv = readFileSync(join(projectRoot, '.env'), 'utf8');
    for (const line of localEnv.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

loadLocalEnvFile();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_PATH: z.string().trim().min(1).optional(),
  CURRENCY: z.string().trim().min(3).max(3).default('CAD'),
  SESSION_SECRET: z.string().min(8).default('lastplate-dev-session-secret-change-me'),
  WEBHOOK_ENCRYPTION_KEY: z.string().trim().optional().default(''),
  OPENAI_API_KEY: z.string().trim().optional().default(''),
  OPENAI_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  PAYPAL_CLIENT_ID: z.string().trim().optional().default(''),
  PAYPAL_CLIENT_SECRET: z.string().trim().optional().default(''),
  PAYPAL_WEBHOOK_ID: z.string().trim().optional().default(''),
  PAYPAL_ENV: z.enum(['sandbox', 'live']).default('sandbox'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  ORDER_RESERVATION_TTL_MINUTES: z.coerce.number().int().min(1).max(240).default(15),
  TRUST_PROXY: z.string().optional().default(''),
  MAP_TILE_URL: z.string().trim().optional().default(''),
  MAP_TILE_ATTRIBUTION: z.string().trim().max(300).optional().default('')
});

const DEFAULT_MAP_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_MAP_TILE_ATTRIBUTION = '© OpenStreetMap contributors';

function resolveMapTileConfig(rawUrl, rawAttribution) {
  const candidate = rawUrl || DEFAULT_MAP_TILE_URL;
  const attribution = rawAttribution || DEFAULT_MAP_TILE_ATTRIBUTION;
  try {
    const testUrl = candidate
      .replaceAll('{s}', 'a')
      .replaceAll('{z}', '1')
      .replaceAll('{x}', '1')
      .replaceAll('{y}', '1')
      .replaceAll('{r}', '');
    const parsed = new URL(testUrl);
    if (parsed.protocol !== 'https:') {
      return { mapTileUrl: DEFAULT_MAP_TILE_URL, mapTileAttribution: DEFAULT_MAP_TILE_ATTRIBUTION, mapTileOrigin: 'https://*.tile.openstreetmap.org' };
    }
    const host = candidate.includes('{s}')
      ? new URL(candidate.replaceAll('{s}', 'sub').replaceAll('{z}', '1').replaceAll('{x}', '1').replaceAll('{y}', '1').replaceAll('{r}', '')).host.replace(/^sub\./, '*.')
      : parsed.host;
    return { mapTileUrl: candidate, mapTileAttribution: attribution, mapTileOrigin: `https://${host}` };
  } catch {
    return { mapTileUrl: DEFAULT_MAP_TILE_URL, mapTileAttribution: DEFAULT_MAP_TILE_ATTRIBUTION, mapTileOrigin: 'https://*.tile.openstreetmap.org' };
  }
}

export function loadConfig(overrides = {}) {
  const merged = {
    ...process.env,
    ...overrides
  };
  const parsed = envSchema.parse(merged);

  const sessionSecrets = parsed.SESSION_SECRET.split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const trustProxy = parsed.TRUST_PROXY === 'true'
    ? 1
    : parsed.TRUST_PROXY === 'false'
      ? false
      : parsed.NODE_ENV === 'production'
        ? 1
        : false;

  const effectiveSessionSecrets = sessionSecrets.length ? sessionSecrets : ['lastplate-dev-session-secret-change-me'];
  const webhookEncryptionKeys = [
    ...(parsed.WEBHOOK_ENCRYPTION_KEY ? [`webhook-v1:${parsed.WEBHOOK_ENCRYPTION_KEY}`] : []),
    ...effectiveSessionSecrets.map((s) => `webhook-v1:${s}`)
  ];

  const mapTile = resolveMapTileConfig(parsed.MAP_TILE_URL, parsed.MAP_TILE_ATTRIBUTION);

  return {
    root: projectRoot,
    publicDir: join(projectRoot, 'public'),
    nodeEnv: parsed.NODE_ENV,
    isProduction: parsed.NODE_ENV === 'production',
    isTest: parsed.NODE_ENV === 'test' || process.argv.includes('--test'),
    port: parsed.PORT,
    databasePath: parsed.DATABASE_PATH || join(projectRoot, 'lastplate.db'),
    currency: parsed.CURRENCY.toUpperCase(),
    co2KgPerMeal: 2.45,
    sessionSecrets: effectiveSessionSecrets,
    sessionCookieName: parsed.NODE_ENV === 'production' ? '__Host-lp.sid' : 'connect.sid',
    guestCookieName: parsed.NODE_ENV === 'production' ? '__Host-lp.guest' : 'lp.guest',
    webhookEncryptionKeys,
    usingDefaultSessionSecret: parsed.SESSION_SECRET === 'lastplate-dev-session-secret-change-me',
    openaiApiKey: parsed.OPENAI_API_KEY,
    openaiModel: parsed.OPENAI_MODEL,
    aiConfigured: Boolean(parsed.OPENAI_API_KEY),
    paypalClientId: parsed.PAYPAL_CLIENT_ID,
    paypalClientSecret: parsed.PAYPAL_CLIENT_SECRET,
    paypalWebhookId: parsed.PAYPAL_WEBHOOK_ID,
    paypalEnv: parsed.PAYPAL_ENV,
    paypalConfigured: Boolean(parsed.PAYPAL_CLIENT_ID && parsed.PAYPAL_CLIENT_SECRET),
    logLevel: parsed.LOG_LEVEL,
    orderReservationTtlMinutes: parsed.ORDER_RESERVATION_TTL_MINUTES,
    trustProxy,
    ...mapTile
  };
}
