import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.mjs';

let instance;
let server;
let baseUrl;

function extractCookies(res) {
  const setCookies = res.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

test.before(async () => {
  instance = createApp({
    configOverrides: {
      DATABASE_PATH: ':memory:',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      SESSION_SECRET: 'test-secret-key-at-least-16-chars'
    }
  });
  await new Promise((resolve) => {
    server = instance.app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://localhost:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  instance.closeResources();
});

test('Observability probes, security headers, metrics, and OpenAPI docs', async () => {
  const live = await fetch(`${baseUrl}/api/health/live`);
  assert.equal(live.status, 200);
  assert.ok(live.headers.get('x-request-id'));
  assert.equal(live.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(live.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.ok(live.headers.get('content-security-policy'));
  assert.doesNotMatch(live.headers.get('content-security-policy'), /script-src[^;]*'unsafe-inline'/);

  const ready = await fetch(`${baseUrl}/api/health/ready`);
  assert.equal(ready.status, 200);
  const readyJson = await ready.json();
  assert.equal(readyJson.status, 'ready');
  assert.equal(readyJson.database, 'ok');
  assert.ok(readyJson.schemaVersion >= 2);

  // Metrics require platform_admin privileges
  const promUnauth = await fetch(`${baseUrl}/api/metrics?format=prometheus`);
  assert.equal(promUnauth.status, 401);

  const openapi = await fetch(`${baseUrl}/api/docs/openapi.json`);
  assert.equal(openapi.status, 200);
  const spec = await openapi.json();
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.paths['/org/analytics']);

  const docsHtml = await fetch(`${baseUrl}/api/docs`);
  assert.equal(docsHtml.status, 200);
});

test('Multi-tenant signup, RBAC permissions, store creation, and cross-tenant isolation', async () => {
  // Org A owner signs up
  const signupA = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Enterprise Bakery Alpha',
      email: 'owner-alpha@example.com',
      password: 'Password123!'
    })
  });
  assert.equal(signupA.status, 201);
  const cookieA = extractCookies(signupA);
  assert.ok(cookieA.includes('connect.sid='));

  const meA = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { cookie: cookieA }
  });
  assert.equal(meA.status, 200);
  const meData = await meA.json();
  assert.equal(meData.activeOrg.role, 'owner');
  assert.ok(meData.permissions.includes('members:manage'));

  // Org A creates a second store
  const storeRes = await fetch(`${baseUrl}/api/org/stores`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA },
    body: JSON.stringify({
      name: 'Alpha — Midtown',
      address: '500 Bloor Street West',
      postalCode: 'M5S 1Y3',
      lat: 43.665,
      lng: -79.408
    })
  });
  assert.equal(storeRes.status, 201);
  const { store } = await storeRes.json();
  assert.equal(store.name, 'Alpha — Midtown');

  // Org A creates a listing in that store
  const listingRes = await fetch(`${baseUrl}/api/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA },
    body: JSON.stringify({
      title: 'Midtown Croissant Rescue Box',
      description: 'Assorted butter croissants and brioche buns baked this morning.',
      category: 'Bakery',
      price: 7,
      originalValue: 18,
      quantity: 2,
      pickupBy: 'Today, 7:30 pm',
      address: store.address,
      storeId: store.id,
      ingredients: 'Wheat, butter, eggs.'
    })
  });
  assert.equal(listingRes.status, 201);
  const { listing } = await listingRes.json();
  assert.equal(listing.storeId, store.id);

  // Org A adds a cashier scoped to that store
  const memberRes = await fetch(`${baseUrl}/api/org/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA },
    body: JSON.stringify({
      name: 'Alpha Cashier',
      email: 'cashier-alpha@example.com',
      password: 'Password123!',
      role: 'cashier',
      storeId: store.id
    })
  });
  assert.equal(memberRes.status, 201);

  // Cashier logs in
  const loginCashier = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'cashier-alpha@example.com',
      password: 'Password123!'
    })
  });
  assert.equal(loginCashier.status, 200);
  const cashierCookie = extractCookies(loginCashier);

  // Cashier CANNOT create listings or add members (RBAC 403)
  const forbiddenCreate = await fetch(`${baseUrl}/api/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cashierCookie },
    body: JSON.stringify({
      title: 'Unauthorized Bundle',
      description: 'Should be rejected by RBAC middleware.',
      price: 5,
      quantity: 1,
      address: '123 Main'
    })
  });
  assert.equal(forbiddenCreate.status, 403);

  // Org B owner signs up and CANNOT modify Org A's listing
  const signupB = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Rival Shop Beta',
      email: 'owner-beta@example.com',
      password: 'Password123!'
    })
  });
  assert.equal(signupB.status, 201);
  const cookieB = extractCookies(signupB);

  const crossTenantPatch = await fetch(`${baseUrl}/api/listings/${listing.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: cookieB },
    body: JSON.stringify({ status: 'inactive' })
  });
  assert.equal(crossTenantPatch.status, 403);

  // Buyer creates an order on Org A's listing with Idempotency-Key
  const idempKey = 'order-idemp-key-001';
  const orderReq1 = await fetch(`${baseUrl}/api/orders/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempKey },
    body: JSON.stringify({ listingId: listing.id, quantity: 1, buyerName: '=HYPERLINK("bad")' })
  });
  assert.equal(orderReq1.status, 200);
  const orderData1 = await orderReq1.json();
  assert.ok(orderData1.checkoutToken);

  // Capture requires a valid signed checkoutToken (prevents integer orderId IDOR)
  const captureNoToken = await fetch(`${baseUrl}/api/orders/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: orderData1.id })
  });
  assert.equal(captureNoToken.status, 400);

  const captureBadToken = await fetch(`${baseUrl}/api/orders/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: orderData1.id, checkoutToken: `${orderData1.id}.${'0'.repeat(64)}` })
  });
  assert.equal(captureBadToken.status, 403);

  const captureOk = await fetch(`${baseUrl}/api/orders/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: orderData1.id, checkoutToken: orderData1.checkoutToken })
  });
  assert.equal(captureOk.status, 200);
  const captureJson = await captureOk.json();
  assert.equal(captureJson.pickupCode, orderData1.pickupCode);

  // Replaying with same Idempotency-Key returns cached order without deducting stock twice
  const orderReq2 = await fetch(`${baseUrl}/api/orders/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempKey },
    body: JSON.stringify({ listingId: listing.id, quantity: 1, buyerName: '=HYPERLINK("bad")' })
  });
  assert.equal(orderReq2.status, 200);
  assert.equal(orderReq2.headers.get('idempotency-replayed'), 'true');
  const orderData2 = await orderReq2.json();
  assert.equal(orderData2.pickupCode, orderData1.pickupCode);

  // Reusing same Idempotency-Key with different payload yields 409 Conflict
  const orderReqConflict = await fetch(`${baseUrl}/api/orders/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempKey },
    body: JSON.stringify({ listingId: listing.id, quantity: 2, buyerName: 'Other' })
  });
  assert.equal(orderReqConflict.status, 409);

  // Trying to buy more than remaining stock (1 left) yields 409 Conflict
  const overStock = await fetch(`${baseUrl}/api/orders/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ listingId: listing.id, quantity: 2, buyerName: 'Greedy' })
  });
  assert.equal(overStock.status, 409);

  // Cashier CAN verify the pickup code for their store
  const verifyRes = await fetch(`${baseUrl}/api/seller/orders/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cashierCookie },
    body: JSON.stringify({ pickupCode: orderData1.pickupCode })
  });
  assert.equal(verifyRes.status, 200);
  const verifyJson = await verifyRes.json();
  assert.equal(verifyJson.success, true);
  assert.equal(verifyJson.order.status, 'picked_up');

  // Re-verifying same code returns 409
  const verifyAgain = await fetch(`${baseUrl}/api/seller/orders/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cashierCookie },
    body: JSON.stringify({ pickupCode: orderData1.pickupCode })
  });
  assert.equal(verifyAgain.status, 409);

  // Analytics, CSV export (with formula-injection escaping), and Audit logs
  const analyticsRes = await fetch(`${baseUrl}/api/org/analytics`, {
    headers: { cookie: cookieA }
  });
  assert.equal(analyticsRes.status, 200);
  const { analytics } = await analyticsRes.json();
  assert.equal(analytics.recoveredRevenue, 7);
  assert.equal(analytics.mealsRescued, 1);

  const csvRes = await fetch(`${baseUrl}/api/org/orders/export`, {
    headers: { cookie: cookieA }
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.match(csvText, /'=HYPERLINK/);

  const auditRes = await fetch(`${baseUrl}/api/org/audit-logs`, {
    headers: { cookie: cookieA }
  });
  assert.equal(auditRes.status, 200);
  const { logs } = await auditRes.json();
  assert.ok(logs.some((l) => l.action === 'order.verified_pickup'));
});

test('API keys authentication, revocation, and webhook registration', async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner-alpha@example.com', password: 'Password123!' })
  });
  assert.equal(login.status, 200);
  const cookie = extractCookies(login);

  const keyCreate = await fetch(`${baseUrl}/api/org/api-keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'POS Integration' })
  });
  assert.equal(keyCreate.status, 201);
  const { apiKey, secret } = await keyCreate.json();
  assert.ok(secret.startsWith('lp_live_'));

  // Authenticate using Bearer API Key
  const sellerListings = await fetch(`${baseUrl}/api/seller/listings`, {
    headers: { authorization: `Bearer ${secret}` }
  });
  assert.equal(sellerListings.status, 200);

  // Revoke API key and verify subsequent use fails with 401
  const revoke = await fetch(`${baseUrl}/api/org/api-keys/${apiKey.id}`, {
    method: 'DELETE',
    headers: { cookie }
  });
  assert.equal(revoke.status, 200);

  const afterRevoke = await fetch(`${baseUrl}/api/seller/listings`, {
    headers: { authorization: `Bearer ${secret}` }
  });
  assert.equal(afterRevoke.status, 401);

  // Webhook creation
  const hookRes = await fetch(`${baseUrl}/api/org/webhooks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ url: 'https://pos.example.com/hook' })
  });
  assert.equal(hookRes.status, 201);
  const hookJson = await hookRes.json();
  assert.ok(hookJson.signingSecret.startsWith('whsec_'));

  // Webhook secret is encrypted at rest in SQLite
  const hookRow = instance.db.prepare('SELECT secret FROM webhooks WHERE id = ?').get(hookJson.webhook.id);
  assert.ok(hookRow.secret.startsWith('enc:v1:'));
  assert.notEqual(hookRow.secret, hookJson.signingSecret);

  // SSRF targets rejected on webhook creation
  for (const badUrl of [
    'http://127.0.0.1:8080/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/hook',
    'http://10.0.0.5/hook',
    'http://[::1]/hook'
  ]) {
    const badRes = await fetch(`${baseUrl}/api/org/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ url: badUrl })
    });
    assert.equal(badRes.status, 400, `Expected SSRF block for ${badUrl}`);
  }

  // Invalid API key scope rejected
  const badKeyRes = await fetch(`${baseUrl}/api/org/api-keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'Bad Scopes', scopes: ['platform:admin'] })
  });
  assert.equal(badKeyRes.status, 400);
});

test('Account lockout after 5 failed logins & order TTL expiration restores stock', async () => {
  for (let i = 0; i < 4; i += 1) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner-beta@example.com', password: 'wrong-password' })
    });
    assert.equal(res.status, 401);
  }

  const fifth = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner-beta@example.com', password: 'wrong-password' })
  });
  assert.equal(fifth.status, 423);

  // Order TTL expiration sweep restores stock
  const listings = await (await fetch(`${baseUrl}/api/listings`)).json();
  const target = listings[0];
  const initialQty = target.quantity;
  const pastIso = new Date(Date.now() - 60_000).toISOString();

  instance.db.prepare(`
    UPDATE listings SET quantity = quantity - 1 WHERE id = ?
  `).run(target.id);
  instance.db.prepare(`
    INSERT INTO orders (listing_id, seller_id, organization_id, store_id, buyer_name, quantity, total, status, pickup_code, expires_at)
    VALUES (?, ?, ?, ?, 'TTL Test', 1, ?, 'created', 'LP-TTL00001', ?)
  `).run(target.id, target.sellerId, target.organizationId, target.storeId, target.price, pastIso);

  const expiredCount = instance.orderService.expireStaleOrders();
  assert.equal(expiredCount, 1);

  const refreshed = await (await fetch(`${baseUrl}/api/listings/${target.id}`)).json();
  assert.equal(refreshed.listing.quantity, initialQty);
});

test('AI safety guard blocks allergy/medical queries', async () => {
  const res = await fetch(`${baseUrl}/api/ai/recommend`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'I have severe celiac disease and peanut allergy' })
  });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.error, /allergy|medical/i);
});

test('Production refuses default SESSION_SECRET; AI draft and metrics enforce RBAC; logout clears cookie', async () => {
  assert.throws(() => {
    createApp({
      configOverrides: {
        DATABASE_PATH: ':memory:',
        NODE_ENV: 'production'
      }
    });
  }, /SESSION_SECRET/);

  // AI draft requires listings:write permission
  const draftUnauth = await fetch(`${baseUrl}/api/ai/draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ shop: 'Test', items: '2 croissants' })
  });
  assert.equal(draftUnauth.status, 401);

  const cashierLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'cashier-alpha@example.com', password: 'Password123!' })
  });
  assert.equal(cashierLogin.status, 200);
  const cashierCookie = extractCookies(cashierLogin);

  const draftCashier = await fetch(`${baseUrl}/api/ai/draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cashierCookie },
    body: JSON.stringify({ shop: 'Test', items: '2 croissants' })
  });
  assert.equal(draftCashier.status, 403);

  const ownerLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner-alpha@example.com', password: 'Password123!' })
  });
  assert.equal(ownerLogin.status, 200);
  const ownerCookie = extractCookies(ownerLogin);

  // Regular merchant gets 403 on /api/metrics
  const metricsMerchant = await fetch(`${baseUrl}/api/metrics`, {
    headers: { cookie: ownerCookie }
  });
  assert.equal(metricsMerchant.status, 403);

  // Owner can use /api/ai/draft
  const draftOwner = await fetch(`${baseUrl}/api/ai/draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ shop: 'Enterprise Bakery Alpha', items: '2 croissants' })
  });
  assert.equal(draftOwner.status, 200);

  // Platform admin can read /api/metrics
  instance.db.prepare("UPDATE users SET platform_role = 'platform_admin' WHERE email = ?")
    .run('owner-alpha@example.com');
  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner-alpha@example.com', password: 'Password123!' })
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = extractCookies(adminLogin);
  assert.notEqual(adminCookie, ownerCookie); // session regenerated on login

  const promAdmin = await fetch(`${baseUrl}/api/metrics?format=prometheus`, {
    headers: { cookie: adminCookie }
  });
  assert.equal(promAdmin.status, 200);
  const promText = await promAdmin.text();
  assert.match(promText, /lastplate_http_requests_total/);

  // Logout clears connect.sid cookie
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie: adminCookie }
  });
  assert.equal(logoutRes.status, 200);
  const logoutCookies = logoutRes.headers.getSetCookie?.() || [];
  assert.ok(logoutCookies.some((c) => c.startsWith('connect.sid=;') || c.includes('Expires=Thu, 01 Jan 1970')));
});
