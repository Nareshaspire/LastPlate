import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp } from '../src/app.mjs';
import { signWebhookPayload } from '../src/lib/crypto.mjs';
import { createRateLimiter } from '../src/middleware/security.mjs';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const realFetch = globalThis.fetch;

function extractCookies(res) {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

async function startTestApp(configOverrides = {}) {
  const instance = createApp({
    configOverrides: {
      DATABASE_PATH: ':memory:',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      SESSION_SECRET: 'coverage-test-secret-at-least-16-chars',
      ...configOverrides
    }
  });
  let server;
  let baseUrl;
  await new Promise((resolve) => {
    server = instance.app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://localhost:${port}`;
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

async function waitFor(fn, { timeoutMs = 1500, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

test('Admin endpoints enforce platform_admin RBAC; logout destroys session; switch-org switches active org', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl, instance } = ctx;

    // Unauthenticated admin access -> 401
    for (const path of ['/api/admin/overview', '/api/admin/organizations', '/api/admin/audit-logs']) {
      const res = await realFetch(`${baseUrl}${path}`);
      assert.equal(res.status, 401, `Expected 401 for unauth ${path}`);
    }

    // Signup Owner A (creates Org A)
    const signupA = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Org Alpha', email: 'a@example.com', password: 'Password123!' })
    });
    assert.equal(signupA.status, 201);
    const cookieA = extractCookies(signupA);
    const dataA = await signupA.json();

    // Non-admin user -> 403
    for (const path of ['/api/admin/overview', '/api/admin/organizations', '/api/admin/audit-logs']) {
      const res = await realFetch(`${baseUrl}${path}`, { headers: { cookie: cookieA } });
      assert.equal(res.status, 403, `Expected 403 for non-admin ${path}`);
    }

    // Signup Owner B (creates Org B) and add User A as manager of Org B
    const signupB = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Org Beta', email: 'b@example.com', password: 'Password123!' })
    });
    assert.equal(signupB.status, 201);
    const cookieB = extractCookies(signupB);
    const dataB = await signupB.json();

    const addA = await realFetch(`${baseUrl}/api/org/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieB },
      body: JSON.stringify({ name: 'User A', email: 'a@example.com', role: 'manager' })
    });
    assert.equal(addA.status, 201);

    // switch-org rejects org where user is not a member
    const badSwitch = await realFetch(`${baseUrl}/api/auth/switch-org`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ organizationId: 99999 })
    });
    assert.equal(badSwitch.status, 403);

    // switch-org succeeds for Org B
    const goodSwitch = await realFetch(`${baseUrl}/api/auth/switch-org`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ organizationId: dataB.organization.id })
    });
    assert.equal(goodSwitch.status, 200);
    const switched = await goodSwitch.json();
    assert.equal(switched.activeOrg.organizationId, dataB.organization.id);

    const meAfterSwitch = await realFetch(`${baseUrl}/api/auth/me`, { headers: { cookie: cookieA } });
    assert.equal(meAfterSwitch.status, 200);
    const meJson = await meAfterSwitch.json();
    assert.equal(meJson.activeOrg.id, dataB.organization.id);
    assert.notEqual(meJson.activeOrg.id, dataA.organization.id);

    // Promote User A to platform_admin and verify admin endpoints return 200
    instance.db.prepare("UPDATE users SET platform_role = 'platform_admin' WHERE email = 'a@example.com'").run();
    const overview = await realFetch(`${baseUrl}/api/admin/overview`, { headers: { cookie: cookieA } });
    assert.equal(overview.status, 200);
    assert.ok((await overview.json()).overview.organizations >= 2);

    const orgs = await realFetch(`${baseUrl}/api/admin/organizations`, { headers: { cookie: cookieA } });
    assert.equal(orgs.status, 200);
    const orgList = (await orgs.json()).organizations;
    assert.ok(Array.isArray(orgList) && orgList.length >= 2);
    assert.equal(typeof orgList[0].storeCount, 'number');
    assert.equal(typeof orgList[0].memberCount, 'number');
    assert.equal(typeof orgList[0].activeListings, 'number');
    assert.ok(orgList[0].createdAt);
    assert.equal(orgList[0].store_count, undefined);

    const logs = await realFetch(`${baseUrl}/api/admin/audit-logs`, { headers: { cookie: cookieA } });
    assert.equal(logs.status, 200);
    assert.ok(Array.isArray((await logs.json()).logs));

    // Logout destroys session and clears cookie
    const logout = await realFetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookieA }
    });
    assert.equal(logout.status, 200);
    const setCookies = logout.headers.getSetCookie?.() || [];
    assert.ok(setCookies.some((c) => c.startsWith('connect.sid=;') || c.includes('Expires=Thu, 01 Jan 1970')));

    const meAfterLogout = await realFetch(`${baseUrl}/api/auth/me`, { headers: { cookie: cookieA } });
    assert.equal(meAfterLogout.status, 401);
  } finally {
    await ctx.close();
  }
});

test('DELETE /api/listings/:id soft-deletes and PATCH /api/orders/:id/status transitions and restocks', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;

    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Corner Bakery', email: 'corner@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);

    const rival = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Rival Bakery', email: 'rival@example.com', password: 'Password123!' })
    });
    const rivalCookie = extractCookies(rival);

    const createdRes = await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Evening Pastry Box',
        description: 'Fresh assorted evening pastries ready for pickup.',
        price: 8,
        quantity: 2,
        address: '100 Main St'
      })
    });
    assert.equal(createdRes.status, 201);
    const { listing } = await createdRes.json();
    assert.equal(createdRes.headers.get('location'), `/api/listings/${listing.id}`);

    // Order 1 unit -> stock drops to 1
    const order1 = await (await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: listing.id, quantity: 1 })
    })).json();

    // Cancel order 1 -> stock restored to 2
    const cancelRes = await realFetch(`${baseUrl}/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'cancelled' })
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).order.status, 'cancelled');

    const afterCancel = await (await realFetch(`${baseUrl}/api/listings/${listing.id}`)).json();
    assert.equal(afterCancel.listing.quantity, 2);

    // Order 1 unit again -> ready -> picked_up -> invalid transition back to cancelled (409)
    const order2 = await (await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: listing.id, quantity: 1 })
    })).json();

    const readyRes = await realFetch(`${baseUrl}/api/orders/${order2.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'ready' })
    });
    assert.equal(readyRes.status, 200);

    const pickupRes = await realFetch(`${baseUrl}/api/orders/${order2.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'picked_up' })
    });
    assert.equal(pickupRes.status, 200);

    const invalidRes = await realFetch(`${baseUrl}/api/orders/${order2.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'cancelled' })
    });
    assert.equal(invalidRes.status, 409);

    // Cross-tenant DELETE -> 403
    const crossDelete = await realFetch(`${baseUrl}/api/listings/${listing.id}`, {
      method: 'DELETE',
      headers: { cookie: rivalCookie }
    });
    assert.equal(crossDelete.status, 403);

    // Owner DELETE soft-deletes listing from public catalog
    const delRes = await realFetch(`${baseUrl}/api/listings/${listing.id}`, {
      method: 'DELETE',
      headers: { cookie }
    });
    assert.equal(delRes.status, 200);

    const publicListings = await (await realFetch(`${baseUrl}/api/listings`)).json();
    assert.equal(publicListings.some((l) => l.id === listing.id), false);
    const fetched = await (await realFetch(`${baseUrl}/api/listings/${listing.id}`)).json();
    assert.equal(fetched.listing.status, 'inactive');
  } finally {
    await ctx.close();
  }
});

test('POST /api/ai/draft and /api/ai/recommend validate input and fall back when OpenAI fails', async () => {
  const ctx = await startTestApp({
    OPENAI_API_KEY: 'sk-test-mock-key'
  });
  try {
    const { baseUrl } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'AI Test Shop', email: 'ai@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);

    // Zod validation rejects missing fields
    const badDraft = await realFetch(`${baseUrl}/api/ai/draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ shop: 'AI Test Shop' })
    });
    assert.equal(badDraft.status, 400);

    const badRec = await realFetch(`${baseUrl}/api/ai/recommend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '   ' })
    });
    assert.equal(badRec.status, 400);

    // Mock OpenAI returning 500 -> both endpoints fall back gracefully
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('https://api.openai.com/')) {
        return new Response(JSON.stringify({ error: 'upstream down' }), { status: 500 });
      }
      return realFetch(url, init);
    };

    const draftRes = await realFetch(`${baseUrl}/api/ai/draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ shop: 'AI Test Shop', items: '3 croissants, 2 muffins', originalValue: 16 })
    });
    assert.equal(draftRes.status, 200);
    const draft = await draftRes.json();
    assert.ok(draft.title);
    assert.equal(draft.suggestedPrice, 8);

    const recRes = await realFetch(`${baseUrl}/api/ai/recommend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'sourdough under $10' })
    });
    assert.equal(recRes.status, 200);
    const rec = await recRes.json();
    assert.ok(Array.isArray(rec.recommendations));
  } finally {
    globalThis.fetch = realFetch;
    await ctx.close();
  }
});

test('Mocked PayPal create failure rolls back stock; non-COMPLETED capture returns 409', async () => {
  const ctx = await startTestApp({
    PAYPAL_CLIENT_ID: 'pp-client',
    PAYPAL_CLIENT_SECRET: 'pp-secret',
    PAYPAL_ENV: 'sandbox'
  });
  try {
    const { baseUrl } = ctx;
    const listings = await (await realFetch(`${baseUrl}/api/listings`)).json();
    const target = listings[0];
    const startQty = target.quantity;

    // 1. PayPal create failure -> 502 and stock restored
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-tok' }), { status: 200 });
      }
      if (s.includes('/v2/checkout/orders') && !s.includes('/capture')) {
        return new Response(JSON.stringify({ message: 'PayPal down' }), { status: 500 });
      }
      return realFetch(url, init);
    };

    const failCreate = await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: target.id, quantity: 1 })
    });
    assert.equal(failCreate.status, 502);

    const afterFail = await (await realFetch(`${baseUrl}/api/listings/${target.id}`)).json();
    assert.equal(afterFail.listing.quantity, startQty);

    // 2. PayPal create succeeds, capture returns PENDING -> 409
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-tok' }), { status: 200 });
      }
      if (s.endsWith('/v2/checkout/orders')) {
        return new Response(JSON.stringify({ id: 'PAYPAL-ORD-123' }), { status: 201 });
      }
      if (s.includes('/PAYPAL-ORD-123/capture')) {
        return new Response(JSON.stringify({ status: 'PENDING' }), { status: 200 });
      }
      return realFetch(url, init);
    };

    const okCreate = await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listingId: target.id, quantity: 1 })
    });
    assert.equal(okCreate.status, 200);
    const created = await okCreate.json();
    assert.equal(created.id, 'PAYPAL-ORD-123');
    assert.ok(created.checkoutToken);

    const pendingCapture = await realFetch(`${baseUrl}/api/orders/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: created.id, checkoutToken: created.checkoutToken })
    });
    assert.equal(pendingCapture.status, 409);
  } finally {
    globalThis.fetch = realFetch;
    await ctx.close();
  }
});

test('Webhook delivery signs HMAC payload, uses redirect: error, and blocks SSRF at delivery time', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl, instance } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Hook Merchant', email: 'hook@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);
    const { organization } = await signup.json();

    // Register webhook pointing to a public IP literal so no external DNS lookup occurs in test
    const hookRes = await realFetch(`${baseUrl}/api/org/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ url: 'https://93.184.216.34/hook', events: ['listing.created'] })
    });
    assert.equal(hookRes.status, 201);
    const { webhook, signingSecret } = await hookRes.json();

    // Inject a blocked SSRF URL directly into DB to verify defense-in-depth at delivery time
    instance.db.prepare(`
      INSERT INTO webhooks (organization_id, url, secret, events, active)
      VALUES (?, 'http://127.0.0.1:9999/internal', 'whsec_blocked', '["listing.created"]', 1)
    `).run(organization.id);
    const blockedHookId = instance.db.prepare('SELECT MAX(id) AS id FROM webhooks').get().id;

    const capturedRequests = [];
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://93.184.216.34/hook' || String(url).includes('127.0.0.1:9999')) {
        capturedRequests.push({ url: String(url), init });
        return new Response('ok', { status: 200 });
      }
      return realFetch(url, init);
    };

    // Trigger listing.created
    const createListing = await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Webhook Trigger Box',
        description: 'Triggers outbound webhook delivery verification.',
        price: 6,
        quantity: 2,
        address: '1 Main St'
      })
    });
    assert.equal(createListing.status, 201);

    const delivery = await waitFor(() =>
      instance.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ?').get(webhook.id)
    );
    const blockedDelivery = await waitFor(() =>
      instance.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ?').get(blockedHookId)
    );

    assert.ok(delivery, 'Expected webhook delivery record');
    assert.equal(delivery.status_code, 200);
    assert.ok(blockedDelivery?.error, 'Expected SSRF delivery error');

    // Only the safe webhook should have reached fetch()
    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].url, 'https://93.184.216.34/hook');
    assert.equal(capturedRequests[0].init.redirect, 'error');

    const headers = capturedRequests[0].init.headers;
    const ts = headers['x-lastplate-timestamp'];
    const sigHeader = headers['x-lastplate-signature'];
    const expectedSig = signWebhookPayload(signingSecret, ts, capturedRequests[0].init.body);
    assert.equal(sigHeader, `t=${ts},v1=${expectedSig}`);
  } finally {
    globalThis.fetch = realFetch;
    await ctx.close();
  }
});

test('Concurrent quantity: 1 reservations allow only one winner', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Race Shop', email: 'race@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);

    const { listing } = await (await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Last One Standing',
        description: 'Only a single bundle is available for this race test.',
        price: 5,
        quantity: 1,
        address: '9 King St'
      })
    })).json();

    const [r1, r2] = await Promise.all([
      realFetch(`${baseUrl}/api/orders/create`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ listingId: listing.id, quantity: 1, buyerName: 'Buyer 1' })
      }),
      realFetch(`${baseUrl}/api/orders/create`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ listingId: listing.id, quantity: 1, buyerName: 'Buyer 2' })
      })
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const after = await (await realFetch(`${baseUrl}/api/listings/${listing.id}`)).json();
    assert.equal(after.listing.quantity, 0);
  } finally {
    await ctx.close();
  }
});

test('Origin guard rejects cross-origin writes; rate limiter returns 429', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const badOrigin = await realFetch(`${baseUrl}/api/ai/recommend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example.com'
      },
      body: JSON.stringify({ query: 'pastry' })
    });
    assert.equal(badOrigin.status, 403);

    const badFetchSite = await realFetch(`${baseUrl}/api/ai/recommend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site'
      },
      body: JSON.stringify({ query: 'pastry' })
    });
    assert.equal(badFetchSite.status, 403);

    // Direct unit check for createRateLimiter (config.isTest raises app-level limits during node --test)
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, keyPrefix: 'unit-rl' });
    const makeRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    const req = { ip: '198.51.100.10', headers: {} };
    const results = [];
    for (let i = 0; i < 3; i += 1) {
      await limiter(req, makeRes(), (err) => results.push(err || 'ok'));
    }
    assert.equal(results[0], 'ok');
    assert.equal(results[1], 'ok');
    assert.equal(results[2]?.statusCode, 429);
  } finally {
    await ctx.close();
  }
});

test('XSS regression: single quote in shop name cannot produce inline JS execution', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const maliciousName = "Baker's 'Oven');alert(1)//";

    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: maliciousName, email: 'xss@example.com', password: 'Password123!' })
    });
    assert.equal(signup.status, 201);
    const cookie = extractCookies(signup);

    const listingRes = await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Quote Test Loaf',
        description: 'Testing safe escaping of single quotes in merchant names.',
        price: 6,
        quantity: 1,
        address: '1 Queen St'
      })
    });
    assert.equal(listingRes.status, 201);

    const res = await realFetch(`${baseUrl}/api/listings`);
    const csp = res.headers.get('content-security-policy') || '';
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);

    const listings = await res.json();
    assert.ok(listings.some((l) => l.shop === maliciousName));

    // Confirm public/app.js and public/flyer.html use no inline event handlers and escape shop name into data-favorite-shop
    const appJs = readFileSync(join(projectRoot, 'public/app.js'), 'utf8');
    const flyerHtml = readFileSync(join(projectRoot, 'public/flyer.html'), 'utf8');
    const indexHtml = readFileSync(join(projectRoot, 'public/index.html'), 'utf8');
    assert.doesNotMatch(appJs, /\bon(click|error|load|change|submit|keydown)=/i);
    assert.doesNotMatch(flyerHtml, /\bon(click|error|load|change|submit|keydown)=/i);
    assert.doesNotMatch(flyerHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(indexHtml, /\bon(click|error|load|change|submit|keydown)=/i);
    assert.doesNotMatch(indexHtml, /style="/i);
    assert.doesNotMatch(flyerHtml, /style="|<style/i);
    assert.match(appJs, /data-favorite-shop="\$\{escapeHTML\(listing\.shop\)\}"/);

    // Missing static assets must return 404 (not SPA index.html), and static CSS carries Cache-Control
    const missingAsset = await realFetch(`${baseUrl}/does-not-exist.png`);
    assert.equal(missingAsset.status, 404);
    const cssRes = await realFetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.ok(cssRes.headers.get('cache-control'));
    const htmlRes = await realFetch(`${baseUrl}/`);
    assert.match(htmlRes.headers.get('cache-control') || '', /no-cache/);
    const metricsUnauth = await realFetch(`${baseUrl}/api/metrics`, { headers: { accept: 'text/plain' } });
    assert.equal(metricsUnauth.status, 401);
  } finally {
    await ctx.close();
  }
});

test('Server-backed buyer order history (/api/orders/mine) and drop alerts (/api/alerts) isolate by X-Client-Id', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl } = ctx;
    const clientA = 'lp_client_alpha_0001';
    const clientB = 'lp_client_beta_0002';

    assert.equal((await realFetch(`${baseUrl}/api/orders/mine`)).status, 400);
    assert.equal((await realFetch(`${baseUrl}/api/alerts`)).status, 400);

    const listings = await (await realFetch(`${baseUrl}/api/listings`)).json();
    const orderRes = await realFetch(`${baseUrl}/api/orders/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': clientA },
      body: JSON.stringify({ listingId: listings[0].id, quantity: 1 })
    });
    assert.equal(orderRes.status, 200);
    const created = await orderRes.json();

    const mineA = await (await realFetch(`${baseUrl}/api/orders/mine`, { headers: { 'x-client-id': clientA } })).json();
    assert.equal(mineA.orders.length, 1);
    assert.equal(mineA.orders[0].pickupCode, created.pickupCode);

    const mineB = await (await realFetch(`${baseUrl}/api/orders/mine`, { headers: { 'x-client-id': clientB } })).json();
    assert.equal(mineB.orders.length, 0);

    const addAlert = await realFetch(`${baseUrl}/api/alerts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': clientA },
      body: JSON.stringify({ shop: 'Morrow & Rye' })
    });
    assert.equal(addAlert.status, 201);
    assert.deepEqual((await addAlert.json()).shops, ['Morrow & Rye']);

    const alertsB = await (await realFetch(`${baseUrl}/api/alerts`, { headers: { 'x-client-id': clientB } })).json();
    assert.deepEqual(alertsB.shops, []);

    const delAlert = await realFetch(`${baseUrl}/api/alerts?shop=${encodeURIComponent('Morrow & Rye')}`, {
      method: 'DELETE',
      headers: { 'x-client-id': clientA }
    });
    assert.equal(delAlert.status, 200);
    assert.deepEqual((await delAlert.json()).shops, []);
  } finally {
    await ctx.close();
  }
});

test('Webhook deliveries API supports inspection, backoff scheduling, and manual retry; pluggable rate-limit store works', async () => {
  const ctx = await startTestApp();
  try {
    const { baseUrl, instance } = ctx;
    const signup = await realFetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Retry Hook Shop', email: 'retryhook@example.com', password: 'Password123!' })
    });
    const cookie = extractCookies(signup);

    const hookRes = await realFetch(`${baseUrl}/api/org/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ url: 'https://93.184.216.34/retry-hook', events: ['listing.created'] })
    });
    assert.equal(hookRes.status, 201);
    const { webhook } = await hookRes.json();

    let calls = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://93.184.216.34/retry-hook') {
        calls += 1;
        if (calls === 1) return new Response('temp error', { status: 503 });
        return new Response('recovered', { status: 200 });
      }
      return realFetch(url, init);
    };

    const createListing = await realFetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: 'Retry Box',
        description: 'Tests webhook backoff and manual retry endpoint.',
        price: 7,
        quantity: 1,
        address: '10 Queen St'
      })
    });
    assert.equal(createListing.status, 201);

    const initialDelivery = await waitFor(() =>
      instance.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ?').get(webhook.id)
    );
    assert.ok(initialDelivery);
    assert.equal(initialDelivery.status, 'retrying');
    assert.equal(initialDelivery.attempt, 1);
    assert.ok(initialDelivery.next_retry_at);

    const listRes = await realFetch(`${baseUrl}/api/org/webhooks/${webhook.id}/deliveries`, {
      headers: { cookie }
    });
    assert.equal(listRes.status, 200);
    const { deliveries } = await listRes.json();
    assert.equal(deliveries.length, 1);

    const retryRes = await realFetch(`${baseUrl}/api/org/webhooks/${webhook.id}/deliveries/${initialDelivery.id}/retry`, {
      method: 'POST',
      headers: { cookie }
    });
    assert.equal(retryRes.status, 200);
    const retried = (await retryRes.json()).delivery;
    assert.equal(retried.status, 'delivered');
    assert.equal(retried.attempt, 2);
    assert.equal(retried.statusCode, 200);

    // Custom pluggable rate-limit store (e.g. Redis adapter contract)
    let storeHits = 0;
    const customStore = {
      async increment() {
        storeHits += 1;
        return { count: storeHits, resetTime: Date.now() + 60_000 };
      }
    };
    const customLimiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, store: customStore });
    const req = { ip: '198.51.100.22', headers: {} };
    const res = { setHeader() {} };
    let first;
    let second;
    await customLimiter(req, res, (e) => { first = e || 'ok'; });
    await customLimiter(req, res, (e) => { second = e || 'ok'; });
    assert.equal(first, 'ok');
    assert.equal(second?.statusCode, 429);
  } finally {
    globalThis.fetch = realFetch;
    await ctx.close();
  }
});
