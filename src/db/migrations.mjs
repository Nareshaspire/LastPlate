import { slugify } from '../lib/validators.mjs';

function getColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
}

function addColumnIfMissing(db, table, column, definition) {
  const cols = getColumns(db, table);
  if (!cols.has(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_core_tables',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS listings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          seller_id INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Bakery',
          price REAL NOT NULL,
          original_value REAL DEFAULT 0,
          quantity INTEGER NOT NULL DEFAULT 1,
          pickup_by TEXT NOT NULL,
          address TEXT NOT NULL,
          image TEXT NOT NULL DEFAULT '🥖',
          tags TEXT DEFAULT '[]',
          ingredients TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(seller_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          listing_id INTEGER NOT NULL,
          seller_id INTEGER NOT NULL,
          buyer_name TEXT NOT NULL DEFAULT 'Guest',
          quantity INTEGER NOT NULL,
          total REAL NOT NULL,
          status TEXT NOT NULL DEFAULT 'reserved',
          pickup_code TEXT NOT NULL,
          paypal_order_id TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(listing_id) REFERENCES listings(id),
          FOREIGN KEY(seller_id) REFERENCES users(id)
        );
      `);
    }
  },
  {
    version: 2,
    name: 'enterprise_multi_tenant_rbac_audit_sessions',
    up(db) {
      addColumnIfMissing(db, 'users', 'platform_role', "TEXT NOT NULL DEFAULT 'user'");
      addColumnIfMissing(db, 'users', 'failed_login_attempts', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'users', 'locked_until', 'TEXT');
      addColumnIfMissing(db, 'users', 'last_login_at', 'TEXT');

      db.exec(`
        CREATE TABLE IF NOT EXISTS organizations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          slug TEXT UNIQUE NOT NULL,
          plan TEXT NOT NULL DEFAULT 'enterprise',
          currency TEXT NOT NULL DEFAULT 'CAD',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS stores (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          address TEXT NOT NULL,
          postal_code TEXT DEFAULT '',
          lat REAL,
          lng REAL,
          timezone TEXT NOT NULL DEFAULT 'America/Toronto',
          default_pickup_by TEXT NOT NULL DEFAULT 'Today, 7:00 pm',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS organization_members (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
          store_id INTEGER,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'disabled')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(organization_id, user_id),
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY(store_id) REFERENCES stores(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
          sid TEXT PRIMARY KEY,
          sess TEXT NOT NULL,
          expired_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expired_at ON sessions(expired_at);

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id INTEGER,
          actor_user_id INTEGER,
          actor_email TEXT,
          action TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT,
          request_id TEXT,
          ip_address TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created ON audit_logs(organization_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

        CREATE TABLE IF NOT EXISTS api_keys (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          key_prefix TEXT NOT NULL,
          key_hash TEXT UNIQUE NOT NULL,
          scopes TEXT NOT NULL DEFAULT '["listings:read","listings:write","orders:read","orders:verify"]',
          created_by_user_id INTEGER,
          last_used_at TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
          FOREIGN KEY(created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS webhooks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id INTEGER NOT NULL,
          url TEXT NOT NULL,
          secret TEXT NOT NULL,
          events TEXT NOT NULL DEFAULT '["order.created","order.paid","order.picked_up","order.cancelled"]',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS webhook_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          webhook_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status_code INTEGER,
          response_body TEXT,
          error TEXT,
          delivered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS idempotency_records (
          key TEXT NOT NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          status_code INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          PRIMARY KEY (key, method, path)
        );
        CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_records(expires_at);
      `);

      addColumnIfMissing(db, 'listings', 'organization_id', 'INTEGER');
      addColumnIfMissing(db, 'listings', 'store_id', 'INTEGER');
      addColumnIfMissing(db, 'listings', 'image_url', 'TEXT');
      addColumnIfMissing(db, 'listings', 'updated_at', 'TEXT');

      addColumnIfMissing(db, 'orders', 'organization_id', 'INTEGER');
      addColumnIfMissing(db, 'orders', 'store_id', 'INTEGER');
      addColumnIfMissing(db, 'orders', 'paypal_order_id', 'TEXT');
      addColumnIfMissing(db, 'orders', 'listing_title_snapshot', 'TEXT');
      addColumnIfMissing(db, 'orders', 'pickup_by_snapshot', 'TEXT');
      addColumnIfMissing(db, 'orders', 'address_snapshot', 'TEXT');
      addColumnIfMissing(db, 'orders', 'idempotency_key', 'TEXT');
      addColumnIfMissing(db, 'orders', 'expires_at', 'TEXT');
      addColumnIfMissing(db, 'orders', 'verified_by_user_id', 'INTEGER');
      addColumnIfMissing(db, 'orders', 'verified_at', 'TEXT');
      addColumnIfMissing(db, 'orders', 'updated_at', 'TEXT');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_listings_status_qty ON listings(status, quantity);
        CREATE INDEX IF NOT EXISTS idx_listings_org_store ON listings(organization_id, store_id);
        CREATE INDEX IF NOT EXISTS idx_orders_org_status ON orders(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_orders_pickup_code ON orders(pickup_code);
        CREATE INDEX IF NOT EXISTS idx_orders_expires_at ON orders(status, expires_at);
      `);

      // Backfill any pre-existing legacy rows into organizations, stores, and memberships.
      const users = db.prepare('SELECT id, name, email FROM users').all();
      for (const user of users) {
        const existingMember = db.prepare('SELECT organization_id FROM organization_members WHERE user_id = ?').get(user.id);
        let orgId = existingMember?.organization_id;
        if (!orgId) {
          const baseSlug = slugify(user.name);
          const slug = `${baseSlug}-${user.id}`;
          const orgRes = db.prepare('INSERT INTO organizations (name, slug) VALUES (?, ?)').run(user.name, slug);
          orgId = Number(orgRes.lastInsertRowid);
          db.prepare('INSERT INTO organization_members (organization_id, user_id, role, status) VALUES (?, ?, ?, ?)')
            .run(orgId, user.id, 'owner', 'active');
        }

        let store = db.prepare('SELECT id FROM stores WHERE organization_id = ? LIMIT 1').get(orgId);
        if (!store) {
          const sampleListing = db.prepare('SELECT address, pickup_by FROM listings WHERE seller_id = ? LIMIT 1').get(user.id);
          const storeRes = db.prepare('INSERT INTO stores (organization_id, name, address, default_pickup_by) VALUES (?, ?, ?, ?)')
            .run(orgId, `${user.name} — Main`, sampleListing?.address || '12 King Street West', sampleListing?.pickup_by || 'Today, 7:00 pm');
          store = { id: Number(storeRes.lastInsertRowid) };
        }

        db.prepare('UPDATE listings SET organization_id = COALESCE(organization_id, ?), store_id = COALESCE(store_id, ?) WHERE seller_id = ?')
          .run(orgId, store.id, user.id);
        db.prepare('UPDATE orders SET organization_id = COALESCE(organization_id, ?), store_id = COALESCE(store_id, ?) WHERE seller_id = ?')
          .run(orgId, store.id, user.id);
      }
    }
  },
  {
    version: 3,
    name: 'buyer_persistence_and_webhook_retries',
    up(db) {
      addColumnIfMissing(db, 'orders', 'buyer_client_id', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_orders_buyer_client_id ON orders(buyer_client_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS buyer_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_id TEXT NOT NULL,
          shop_name TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(client_id, shop_name)
        );
        CREATE INDEX IF NOT EXISTS idx_buyer_subscriptions_client ON buyer_subscriptions(client_id);
      `);

      addColumnIfMissing(db, 'webhook_deliveries', 'attempt', 'INTEGER NOT NULL DEFAULT 1');
      addColumnIfMissing(db, 'webhook_deliveries', 'status', "TEXT NOT NULL DEFAULT 'delivered'");
      addColumnIfMissing(db, 'webhook_deliveries', 'next_retry_at', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry ON webhook_deliveries(status, next_retry_at);
      `);
    }
  },
  {
    version: 4,
    name: 'explicit_dietary_and_org_scoped_subscriptions',
    up(db) {
      addColumnIfMissing(db, 'listings', 'dietary_tags', "TEXT NOT NULL DEFAULT '[]'");
      addColumnIfMissing(db, 'buyer_subscriptions', 'organization_id', 'INTEGER');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_buyer_subscriptions_org ON buyer_subscriptions(organization_id);
        UPDATE buyer_subscriptions
        SET organization_id = (
          SELECT o.id FROM organizations o
          WHERE LOWER(o.name) = LOWER(buyer_subscriptions.shop_name)
          LIMIT 1
        )
        WHERE organization_id IS NULL;
      `);
    }
  },
  {
    version: 5,
    name: 'verified_order_ratings',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS order_ratings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER UNIQUE NOT NULL,
          organization_id INTEGER NOT NULL,
          listing_id INTEGER NOT NULL,
          buyer_client_id TEXT NOT NULL,
          rating INTEGER NOT NULL CHECK(rating IN (1, -1)),
          comment TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE,
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
          FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_order_ratings_org ON order_ratings(organization_id);
      `);
    }
  }
];

export function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version)
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(migration.version, migration.name);
    })();
  }
}

export function getMigrationVersion(db) {
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
  return Number(row?.version || 0);
}
