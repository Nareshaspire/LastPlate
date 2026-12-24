import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createApp } from '../src/app.mjs';
import { runMigrations, getMigrationVersion } from '../src/db/migrations.mjs';
import { renderQRCodeSVG } from '../public/js/qr.js';

const realFetch = globalThis.fetch;

function extractCookies(res) {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

async function startTestApp(configOverrides = {}) {
  const instance = createApp({
    configOverrides: {
      NODE_ENV: 'test',
      PORT: 0,
      DATABASE_PATH: ':memory:',
      SESSION_SECRET: 'test-session-secret-recitation8-key',
      LOG_LEVEL: 'silent',
      ...configOverrides
    }
  });
  let server;
  let baseUrl;
  await new Promise((resolve) => {
    server = instance.app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
  return {
    instance,
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      instance.closeResources();
    }
  };
}

test('Unicode & international fixtures: signup slug, listing, order, CSV export, and UTF-8 QR matrix', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Boulangerie Étoile — café & 焼きたてパン',
        email: 'etoile@example.com',
        password: 'Password123!'
      })
    });
    assert.equal(signup.status, 201);
    const cookie = extractCookies(signup);
    const { organization } = await signup.json();
    assert.match(organization.slug, /^[a-z0-9-]+$/);

    const listingRes = await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Crème Brûlée Box 🥐',
        description: 'Assorted pâtisseries fraîchement sorties du four.',
        category: 'Bakery',
        price: 6.5,
        originalValue: 18,
        quantity: 2,
        pickupBy: 'Today, 7:00 pm',
        address: '120 Rue Saint-Denis, Montréal',
        dietary: ['Vegetarian']
      })
    });
    assert.equal(listingRes.status, 201);
    const listing = (await listingRes.json()).listing;
    assert.equal(listing.title, 'Crème Brûlée Box 🥐');
    assert.deepEqual(listing.dietary, ['Vegetarian']);

    const orderRes = await realFetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_unicode_001' },
      body: JSON.stringify({
        listingId: listing.id,
        quantity: 1,
        buyerName: 'José Núñez / 大和'
      })
    });
    assert.equal(orderRes.status, 201);

    const csvRes = await realFetch(`${baseUrl}/api/org/orders/export`, { headers: { cookie } });
    assert.equal(csvRes.status, 200);
    const disp = csvRes.headers.get('content-disposition') || '';
    assert.match(disp, /^attachment; filename="lastplate-orders-[a-z0-9-]+\.csv"$/);
    const csv = await csvRes.text();
    assert.ok(csv.includes('José Núñez / 大和'));
    assert.ok(csv.includes('Crème Brûlée Box 🥐'));

    const svg = renderQRCodeSVG('LP-ÉTOILE-🥐', 140);
    assert.ok(svg.startsWith('<svg') && svg.includes('role="img"'));
  } finally {
    await ctx.close();
  }
});

test('Cross-tenant IDOR negative matrix and last-active-owner protection', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;

    const signupA = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Org Alpha', email: 'alpha@example.com', password: 'Password123!' })
    });
    const cookieA = extractCookies(signupA);
    const orgA = await signupA.json();

    const signupB = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Org Beta', email: 'beta@example.com', password: 'Password123!' })
    });
    const cookieB = extractCookies(signupB);

    const storeA = (await (await realFetch(`${baseUrl}/api/org/stores`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ name: 'Alpha Annex', address: '1 Alpha Way' })
    })).json()).store;

    const memberA = (await (await realFetch(`${baseUrl}/api/org/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ name: 'Alpha Staff', email: 'staff@alpha.example.com', password: 'Password123!', role: 'cashier' })
    })).json()).member;

    const keyA = (await (await realFetch(`${baseUrl}/api/org/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ name: 'Alpha POS Key' })
    })).json()).apiKey;

    const hookA = (await (await realFetch(`${baseUrl}/api/org/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ url: 'https://93.184.216.34/alpha-hook', events: ['order.created'] })
    })).json()).webhook;

    // Org B tries to mutate/read every Org A resource by ID
    const idorChecks = [
      realFetch(`${baseUrl}/api/org/stores/${storeA.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({ name: 'Hijacked' })
      }),
      realFetch(`${baseUrl}/api/org/members/${memberA.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({ role: 'owner' })
      }),
      realFetch(`${baseUrl}/api/org/api-keys/${keyA.id}`, {
        method: 'DELETE',
        headers: { cookie: cookieB }
      }),
      realFetch(`${baseUrl}/api/org/webhooks/${hookA.id}`, {
        method: 'DELETE',
        headers: { cookie: cookieB }
      }),
      realFetch(`${baseUrl}/api/org/webhooks/${hookA.id}/deliveries`, {
        headers: { cookie: cookieB }
      }),
      realFetch(`${baseUrl}/api/org/webhooks/${hookA.id}/deliveries/9999/retry`, {
        method: 'POST',
        headers: { cookie: cookieB }
      })
    ];
    for (const req of idorChecks) {
      const res = await req;
      assert.ok([403, 404].includes(res.status), `Expected 403/404, got ${res.status}`);
    }

    // Confirm Org A store name remained intact
    const storesAfter = (await (await realFetch(`${baseUrl}/api/org/stores`, { headers: { cookie: cookieA } })).json()).stores;
    assert.ok(storesAfter.some((s) => s.id === storeA.id && s.name === 'Alpha Annex'));

    // Sole active owner of Org A cannot be demoted or disabled (even by another caller / self)
    const membersA = (await (await realFetch(`${baseUrl}/api/org/members`, { headers: { cookie: cookieA } })).json()).members;
    const ownerRow = membersA.find((m) => m.userId === orgA.user.id);
    const selfDemote = await realFetch(`${baseUrl}/api/org/members/${ownerRow.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ role: 'manager' })
    });
    assert.ok([403, 409].includes(selfDemote.status));
  } finally {
    await ctx.close();
  }
});

test('PayPal invalid webhook signature returns 401; refund HTTP 500 reverts refund_pending to paid without restocking', async () => {
  const ctx = await startTestApp({
    PAYPAL_CLIENT_ID: 'mock-pp-id',
    PAYPAL_CLIENT_SECRET: 'mock-pp-secret',
    PAYPAL_WEBHOOK_ID: 'mock-wh-id',
    CURRENCY: 'CAD'
  });
  try {
    const { baseUrl, instance } = ctx;
    const listings = await (await realFetch(`${baseUrl}/api/listings`)).json();
    const target = listings.find((l) => l.shop.includes('Morrow') && l.quantity >= 2);
    const startQty = target.quantity;

    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'mock-tok' }), { status: 200 });
      if (s.endsWith('/v2/checkout/orders')) return new Response(JSON.stringify({ id: 'PP-FAIL-1' }), { status: 201 });
      if (s.includes('/PP-FAIL-1/capture')) {
        return new Response(JSON.stringify({
          status: 'COMPLETED',
          purchase_units: [{ payments: { captures: [{ id: 'CAP-FAIL-1', amount: { currency_code: 'CAD', value: Number(target.price).toFixed(2) } }] } }]
        }), { status: 200 });
      }
      if (s.includes('/v1/notifications/verify-webhook-signature')) {
        return new Response(JSON.stringify({ verification_status: 'FAILURE' }), { status: 200 });
      }
      if (s.endsWith('/v2/checkout/orders/PP-FAIL-1')) {
        return new Response(JSON.stringify({
          purchase_units: [{ payments: { captures: [{ id: 'CAP-FAIL-1', amount: { currency_code: 'CAD', value: Number(target.price).toFixed(2) } }] } }]
        }), { status: 200 });
      }
      if (s.includes('/v2/payments/captures/CAP-FAIL-1/refund')) {
        return new Response(JSON.stringify({ message: 'Upstream PayPal outage' }), { status: 500 });
      }
      return realFetch(url, init);
    };

    // 1. Invalid webhook signature -> 401
    const badWh = await realFetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {} })
    });
    assert.equal(badWh.status, 401);

    // 2. Create + capture paid order
    const created = await (await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: target.id, quantity: 1 })
    })).json();
    const capRes = await realFetch(`${baseUrl}/api/orders/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: created.id, checkoutToken: created.checkoutToken })
    });
    assert.equal(capRes.status, 200);
    const paidRow = instance.db.prepare('SELECT id FROM orders WHERE paypal_order_id = ?').get('PP-FAIL-1');

    // 3. Refund HTTP 500 -> 502, order reverted from refund_pending back to paid, stock untouched
    const loginRes = await realFetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'shop@morrowandrye.com', password: 'password123' })
    });
    const cookie = extractCookies(loginRes);
    const cancelRes = await realFetch(`${baseUrl}/api/orders/${paidRow.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'cancelled' })
    });
    assert.equal(cancelRes.status, 502);
    assert.equal(instance.db.prepare('SELECT status FROM orders WHERE id = ?').get(paidRow.id).status, 'paid');
    assert.equal((await (await realFetch(`${baseUrl}/api/listings/${target.id}`)).json()).listing.quantity, startQty - 1);
  } finally {
    globalThis.fetch = realFetch;
    await ctx.close();
  }
});

test('Populated SQLite v3 -> v4 migration preserves rows and backfills dietary_tags & organization_id', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      INSERT INTO schema_migrations (version, name) VALUES (1, 'initial_core_tables'), (2, 'enterprise_multi_tenant_rbac_audit_sessions'), (3, 'buyer_persistence_and_webhook_retries');

      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
      CREATE TABLE organizations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL);
      CREATE TABLE listings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, seller_id INTEGER NOT NULL, organization_id INTEGER, store_id INTEGER,
        title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Bakery',
        price REAL NOT NULL, original_value REAL DEFAULT 0, quantity INTEGER NOT NULL DEFAULT 1,
        pickup_by TEXT NOT NULL, address TEXT NOT NULL, image TEXT NOT NULL DEFAULT '🥖', tags TEXT DEFAULT '[]',
        ingredients TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', image_url TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT
      );
      CREATE TABLE buyer_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, shop_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(client_id, shop_name)
      );
      CREATE TABLE webhook_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT, webhook_id INTEGER NOT NULL, event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL, status_code INTEGER, response_body TEXT, error TEXT,
        attempt INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'delivered', next_retry_at TEXT,
        delivered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    const userId = Number(db.prepare("INSERT INTO users (name, email, password_hash) VALUES ('Legacy Baker', 'leg@example.com', 'hash')").run().lastInsertRowid);
    const orgId = Number(db.prepare("INSERT INTO organizations (name, slug) VALUES ('Legacy Bakery', 'legacy-bakery')").run().lastInsertRowid);
    const listingId = Number(db.prepare(`
      INSERT INTO listings (seller_id, organization_id, title, description, price, quantity, pickup_by, address)
      VALUES (?, ?, 'Morning Loaf', 'Fresh loaf baked at dawn.', 5.0, 2, 'Today, 6:00 pm', '1 Main St')
    `).run(userId, orgId).lastInsertRowid);
    db.prepare("INSERT INTO buyer_subscriptions (client_id, shop_name) VALUES ('lp_client_v3_001', 'legacy bakery')").run();

    runMigrations(db);
    assert.ok(getMigrationVersion(db) >= 4);

    const listing = db.prepare('SELECT title, dietary_tags FROM listings WHERE id = ?').get(listingId);
    assert.equal(listing.title, 'Morning Loaf');
    assert.equal(listing.dietary_tags, '[]');

    const sub = db.prepare('SELECT organization_id, shop_name FROM buyer_subscriptions WHERE client_id = ?').get('lp_client_v3_001');
    assert.equal(sub.organization_id, orgId);
  } finally {
    db.close();
  }
});

test('Signed guest cookie overrides spoofed X-Client-Id, rejects tampered cookie (401), and pins webhook socket IP', async () => {
  const http = await import('node:http');
  const { resolveSafeWebhookTarget, pinnedWebhookPost } = await import('../src/lib/url-guard.mjs');

  // 1. Signed guest cookie lifecycle
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const listings = await (await realFetch(`${baseUrl}/api/listings`)).json();
    const target = listings.find((l) => l.quantity >= 1);

    const createRes = await realFetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: target.id, quantity: 1 })
    });
    assert.equal(createRes.status, 201);
    const setCookies = createRes.headers.getSetCookie?.() || [];
    const guestSetCookie = setCookies.find((c) => c.startsWith('lp.guest='));
    assert.ok(guestSetCookie, 'Expected HttpOnly lp.guest cookie to be issued');
    assert.match(guestSetCookie, /HttpOnly/i);
    assert.match(guestSetCookie, /SameSite=Lax/i);
    const guestCookiePair = guestSetCookie.split(';')[0];

    // Valid signed cookie takes priority over spoofed X-Client-Id header
    const mineRes = await realFetch(`${baseUrl}/api/orders/mine`, {
      headers: { cookie: guestCookiePair, 'X-Client-Id': 'lp_client_spoofed_999' }
    });
    assert.equal(mineRes.status, 200);
    const { orders } = await mineRes.json();
    assert.equal(orders.length, 1);

    // Tampered guest cookie is rejected with 401 on guest endpoints (does NOT fall back to header)
    const tamperedCookie = `${guestCookiePair.slice(0, -1)}${guestCookiePair.endsWith('a') ? 'b' : 'a'}`;
    assert.equal((await realFetch(`${baseUrl}/api/orders/mine`, {
      headers: { cookie: tamperedCookie, 'X-Client-Id': 'lp_client_spoofed_999' }
    })).status, 401);
    assert.equal((await realFetch(`${baseUrl}/api/alerts`, {
      headers: { cookie: tamperedCookie, 'X-Client-Id': 'lp_client_spoofed_999' }
    })).status, 401);
  } finally {
    await ctx.close();
  }

  // 2. DNS-rebinding defense: resolveSafeWebhookTarget returns pinned IP and pinnedWebhookPost connects to it & rejects redirects
  const resolved = await resolveSafeWebhookTarget('https://hooks.example.com/events', {
    isProduction: true,
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }]
  });
  assert.equal(resolved.pinnedIp, '93.184.216.34');
  assert.equal(resolved.family, 4);

  await assert.rejects(
    () => resolveSafeWebhookTarget('https://rebind.example.com/hook', {
      isProduction: true,
      lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }]
    }),
    /blocked/i
  );

  // Local socket test proving pinnedWebhookPost connects using pinnedIp (even with bogus hostname) & rejects 302 redirect
  let mode = 'ok';
  const mockServer = http.createServer((req, res) => {
    if (mode === 'redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9999/internal' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ received: req.headers['x-test-pin'] }));
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = mockServer.address();
    const okRes = await pinnedWebhookPost({
      url: new URL(`http://nonexistent.invalid:${port}/hook`),
      pinnedIp: '127.0.0.1',
      family: 4,
      headers: { 'content-type': 'application/json', 'x-test-pin': 'yes' },
      body: '{"ok":true}'
    });
    assert.equal(okRes.status, 200);
    assert.equal(JSON.parse(await okRes.text()).received, 'yes');

    mode = 'redirect';
    await assert.rejects(
      () => pinnedWebhookPost({
        url: new URL(`http://nonexistent.invalid:${port}/hook`),
        pinnedIp: '127.0.0.1',
        family: 4,
        headers: { 'content-type': 'application/json' },
        body: '{}'
      }),
      /redirect rejected/i
    );
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('Feature 1: merchant inline edit (PATCH) and 1-tap repost preserve snapshots and enforce tenant isolation', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;

    const signupA = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Repost Bakery A', email: 'reposta@example.com', password: 'Password123!' })
    });
    const cookieA = extractCookies(signupA);

    const signupB = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Repost Bakery B', email: 'repostb@example.com', password: 'Password123!' })
    });
    const cookieB = extractCookies(signupB);

    const orig = (await (await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        title: 'Yesterday Sourdough Box',
        description: 'Two country loaves and a baguette baked fresh.',
        category: 'Bakery',
        price: 8,
        originalValue: 22,
        quantity: 1,
        pickupBy: 'Yesterday, 7:00 pm',
        address: '42 Queen St W',
        dietary: ['Vegan']
      })
    })).json()).listing;

    // Cross-tenant repost must fail with 403
    const crossRepost = await realFetch(`${baseUrl}/api/listings/${orig.id}/repost`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieB },
      body: JSON.stringify({ quantity: 3 })
    });
    assert.equal(crossRepost.status, 403);

    // Inline edit updates price, qty, and pickupBy
    const editRes = await realFetch(`${baseUrl}/api/listings/${orig.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ price: 6.5, quantity: 0, pickupBy: 'Today, 6:30 pm' })
    });
    assert.equal(editRes.status, 200);
    const edited = (await editRes.json()).listing;
    assert.equal(edited.price, 6.5);
    assert.equal(edited.quantity, 0);
    assert.equal(edited.pickupBy, 'Today, 6:30 pm');

    // Repost creates a NEW active listing cloning merchant-declared dietary tags & defaulting quantity >= 1
    const repostRes = await realFetch(`${baseUrl}/api/listings/${orig.id}/repost`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ price: 7, pickupBy: 'Today, 7:30 pm' })
    });
    assert.equal(repostRes.status, 201);
    assert.ok(repostRes.headers.get('location')?.startsWith('/api/listings/'));
    const reposted = (await repostRes.json()).listing;
    assert.notEqual(reposted.id, orig.id);
    assert.equal(reposted.status, 'active');
    assert.equal(reposted.price, 7);
    assert.equal(reposted.quantity, 4); // defaulted since original was sold out (0)
    assert.equal(reposted.pickupBy, 'Today, 7:30 pm');
    assert.deepEqual(reposted.dietary, ['Vegan']);

    // Original remains untouched
    const origAfter = (await (await realFetch(`${baseUrl}/api/listings/${orig.id}`)).json()).listing;
    assert.equal(origAfter.quantity, 0);
    assert.equal(origAfter.price, 6.5);
  } finally {
    await ctx.close();
  }
});

test('Feature 2: seller orders status filter (manual_review / invalid 400) and streaming CSV export', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl, instance } = ctx;
    const signupA = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ops Bakery A', email: 'opsa@example.com', password: 'Password123!' })
    });
    const cookieA = extractCookies(signupA);
    const orgA = await signupA.json();

    const listingA = (await (await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        title: 'Ops Test Bundle',
        description: 'Fresh items for ops reconciliation testing.',
        category: 'Bakery',
        price: 9,
        originalValue: 20,
        quantity: 5,
        pickupBy: 'Today, 8:00 pm',
        address: '10 Ops Way'
      })
    })).json()).listing;

    const order1 = (await (await realFetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: listingA.id, quantity: 1, buyerName: '=SUM(1,2)' })
    })).json()).order;
    const order2 = (await (await realFetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: listingA.id, quantity: 1, buyerName: 'Normal Buyer' })
    })).json()).order;

    // Flag order1 as manual_review directly
    instance.db.prepare("UPDATE orders SET status = 'manual_review' WHERE id = ?").run(order1.id);

    // Invalid status filter -> 400
    assert.equal((await realFetch(`${baseUrl}/api/seller/orders?status=bogus`, { headers: { cookie: cookieA } })).status, 400);

    // ?status=manual_review returns only order1 for orgA
    const mrRes = await realFetch(`${baseUrl}/api/seller/orders?status=manual_review`, { headers: { cookie: cookieA } });
    assert.equal(mrRes.status, 200);
    const mrOrders = (await mrRes.json()).orders;
    assert.equal(mrOrders.length, 1);
    assert.equal(mrOrders[0].id, order1.id);
    assert.equal(mrOrders[0].organizationId, orgA.organization.id);

    // Streaming CSV returns both rows and neutralizes formula injection
    const csvRes = await realFetch(`${baseUrl}/api/org/orders/export`, { headers: { cookie: cookieA } });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 3); // header + 2 orders
    assert.ok(csv.includes("'=SUM(1,2)"));
    assert.ok(csv.includes('Normal Buyer'));
    assert.ok(csv.includes(order2.pickupCode));
  } finally {
    await ctx.close();
  }
});

test('Feature 5: verified post-pickup ratings enforce ownership, picked_up state, single vote, and >=3 threshold', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Rated Bakery', email: 'rated@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);

    const listing = (await (await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Rated Sourdough Box',
        description: 'Fresh sourdough box for verified rating test.',
        category: 'Bakery',
        price: 7,
        originalValue: 18,
        quantity: 6,
        pickupBy: 'Today, 7:00 pm',
        address: '5 Rating Rd'
      })
    })).json()).listing;

    const createAndPickup = async (clientId, doPickup = true) => {
      const o = (await (await realFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Client-Id': clientId },
        body: JSON.stringify({ listingId: listing.id, quantity: 1 })
      })).json()).order;
      if (doPickup) {
        const p = await realFetch(`${baseUrl}/api/seller/orders/verify`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ pickupCode: o.pickupCode })
        });
        assert.equal(p.status, 200);
      }
      return o;
    };

    // Unpicked order cannot be rated -> 409
    const pendingOrder = await createAndPickup('lp_client_rater_000', false);
    assert.equal((await realFetch(`${baseUrl}/api/orders/${pendingOrder.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_rater_000' },
      body: JSON.stringify({ rating: 1 })
    })).status, 409);

    const o1 = await createAndPickup('lp_client_rater_001');
    const o2 = await createAndPickup('lp_client_rater_002');
    const o3 = await createAndPickup('lp_client_rater_003');

    // Wrong buyer cannot rate -> 403
    assert.equal((await realFetch(`${baseUrl}/api/orders/${o1.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_wrong_999' },
      body: JSON.stringify({ rating: 1 })
    })).status, 403);

    // Rate o1 (+1) -> 201; duplicate vote -> 409; below threshold (<3) positivePercent stays null
    assert.equal((await realFetch(`${baseUrl}/api/orders/${o1.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_rater_001' },
      body: JSON.stringify({ rating: 1 })
    })).status, 201);
    assert.equal((await realFetch(`${baseUrl}/api/orders/${o1.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_rater_001' },
      body: JSON.stringify({ rating: -1 })
    })).status, 409);

    let afterOne = (await (await realFetch(`${baseUrl}/api/listings/${listing.id}`)).json()).listing;
    assert.equal(afterOne.ratingCount, 1);
    assert.equal(afterOne.positivePercent, null);

    // Add o2 (+1) and o3 (-1) -> threshold reached (3 ratings, 67% positive)
    assert.equal((await realFetch(`${baseUrl}/api/orders/${o2.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_rater_002' },
      body: JSON.stringify({ rating: 1 })
    })).status, 201);
    assert.equal((await realFetch(`${baseUrl}/api/orders/${o3.id}/rating`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Client-Id': 'lp_client_rater_003' },
      body: JSON.stringify({ rating: -1 })
    })).status, 201);

    const afterThree = (await (await realFetch(`${baseUrl}/api/listings/${listing.id}`)).json()).listing;
    assert.equal(afterThree.ratingCount, 3);
    assert.equal(afterThree.positivePercent, 67);

    // Buyer /api/orders/mine includes their submitted rating
    const mine = (await (await realFetch(`${baseUrl}/api/orders/mine`, {
      headers: { 'X-Client-Id': 'lp_client_rater_003' }
    })).json()).orders;
    assert.equal(mine[0].rating, -1);
  } finally {
    await ctx.close();
  }
});

test('Production launch readiness: legal pages, manifest icons, live PayPal CSP, and configurable MAP_TILE_URL', async () => {
  const ctxLive = await startTestApp({
    PAYPAL_ENV: 'live',
    MAP_TILE_URL: 'https://{s}.tiles.example.com/{z}/{x}/{y}.png',
    MAP_TILE_ATTRIBUTION: '© Example Maps'
  });
  try {
    const { baseUrl } = ctxLive;

    for (const page of ['/privacy.html', '/terms.html']) {
      const res = await realFetch(`${baseUrl}${page}`);
      assert.equal(res.status, 200);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /connect-src[^;]*https:\/\/api-m\.paypal\.com/);
      assert.match(csp, /img-src[^;]*https:\/\/\*\.tiles\.example\.com/);
      assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
      const html = await res.text();
      assert.doesNotMatch(html, /<script[\s>]/i);
    }

    const cfg = await (await realFetch(`${baseUrl}/api/config`)).json();
    assert.equal(cfg.mapTileUrl, 'https://{s}.tiles.example.com/{z}/{x}/{y}.png');
    assert.equal(cfg.mapTileAttribution, '© Example Maps');

    const manifest = await (await realFetch(`${baseUrl}/manifest.json`)).json();
    const icons = manifest.icons || [];
    assert.ok(icons.some((i) => i.sizes === '192x192' && i.purpose === 'any'));
    assert.ok(icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
    assert.ok(icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    for (const icon of icons) {
      const iconRes = await realFetch(`${baseUrl}${icon.src}`);
      assert.equal(iconRes.status, 200, `Missing icon asset ${icon.src}`);
    }
  } finally {
    await ctxLive.close();
  }

  // Non-HTTPS MAP_TILE_URL safely falls back to OpenStreetMap
  const ctxFallback = await startTestApp({
    MAP_TILE_URL: 'http://insecure.example.com/{z}/{x}/{y}.png'
  });
  try {
    const cfg = await (await realFetch(`${ctxFallback.baseUrl}/api/config`)).json();
    assert.equal(cfg.mapTileUrl, 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png');
  } finally {
    await ctxFallback.close();
  }
});
