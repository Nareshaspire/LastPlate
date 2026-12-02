import { Router } from 'express';

const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'LastPlate Enterprise API',
    version: '2.0.0',
    description: 'Multi-tenant surplus food marketplace API with RBAC, store management, transactional order reservations, idempotency, webhooks, audit logs, and observability.'
  },
  servers: [{ url: '/api' }],
  components: {
    securitySchemes: {
      sessionCookie: { type: 'apiKey', in: 'cookie', name: 'connect.sid' },
      bearerApiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'lp_live_...' },
      headerApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' }
    }
  },
  paths: {
    '/health': { get: { summary: 'Basic health check', tags: ['Observability'] } },
    '/health/live': { get: { summary: 'Kubernetes liveness probe', tags: ['Observability'] } },
    '/health/ready': { get: { summary: 'Database readiness & schema version probe', tags: ['Observability'] } },
    '/metrics': { get: { summary: 'Prometheus or JSON service metrics', tags: ['Observability'] } },
    '/config': { get: { summary: 'Public runtime configuration', tags: ['Public'] } },
    '/listings': {
      get: { summary: 'List active surplus bundles (filterable by category, dietary, q, orgId, storeId)', tags: ['Marketplace'] },
      post: { summary: 'Create a surplus bundle (requires listings:write)', tags: ['Merchant'], security: [{ sessionCookie: [] }, { bearerApiKey: [] }] }
    },
    '/listings/{id}': {
      get: { summary: 'Get listing details', tags: ['Marketplace'] },
      patch: { summary: 'Update a listing (requires listings:write)', tags: ['Merchant'] },
      delete: { summary: 'Soft-delete a listing (requires listings:write)', tags: ['Merchant'] }
    },
    '/orders/create': {
      post: { summary: 'Reserve inventory and initiate demo or PayPal checkout (supports Idempotency-Key)', tags: ['Checkout'] }
    },
    '/orders/capture': {
      post: { summary: 'Capture PayPal payment or finalize demo reservation (supports Idempotency-Key)', tags: ['Checkout'] }
    },
    '/orders/{id}/status': {
      patch: { summary: 'Transition order state (requires orders:manage)', tags: ['Merchant'] }
    },
    '/seller/orders/verify': {
      post: { summary: 'Verify buyer pickup code at counter (requires orders:verify)', tags: ['Merchant'] }
    },
    '/auth/signup': { post: { summary: 'Register merchant account + default organization & store', tags: ['Auth'] } },
    '/auth/login': { post: { summary: 'Sign in with brute-force lockout protection', tags: ['Auth'] } },
    '/auth/me': { get: { summary: 'Current user, active organization, memberships, and RBAC permissions', tags: ['Auth'] } },
    '/org': { get: { summary: 'Organization summary, stores, and permissions', tags: ['Organization'] } },
    '/org/stores': {
      get: { summary: 'List organization stores', tags: ['Organization'] },
      post: { summary: 'Create store location (requires stores:manage)', tags: ['Organization'] }
    },
    '/org/members': {
      get: { summary: 'List staff members & roles (requires members:manage)', tags: ['RBAC'] },
      post: { summary: 'Add/invite staff member with role & optional store scope', tags: ['RBAC'] }
    },
    '/org/analytics': { get: { summary: 'Real SQL-backed revenue, meals rescued, CO2, and per-store breakdown', tags: ['Analytics'] } },
    '/org/orders/export': { get: { summary: 'Export organization orders as CSV', tags: ['Analytics'] } },
    '/org/audit-logs': { get: { summary: 'Immutable organization audit trail', tags: ['Compliance'] } },
    '/org/api-keys': {
      get: { summary: 'List organization API keys', tags: ['Integrations'] },
      post: { summary: 'Issue scoped POS API key (requires apikeys:manage)', tags: ['Integrations'] }
    },
    '/org/webhooks': {
      get: { summary: 'List organization webhooks', tags: ['Integrations'] },
      post: { summary: 'Register HMAC-SHA256 webhook subscription (requires webhooks:manage)', tags: ['Integrations'] }
    },
    '/ai/draft': { post: { summary: 'Generate structured seller bundle copy', tags: ['AI'] } },
    '/ai/recommend': { post: { summary: 'Natural-language surplus bundle matching', tags: ['AI'] } }
  }
};

export function createDocsRoutes() {
  const router = Router();

  router.get('/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });

  router.get('/', (_req, res) => {
    const rows = Object.entries(openApiSpec.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, meta]) => `
        <tr>
          <td><span class="method ${method}">${method.toUpperCase()}</span></td>
          <td><code>/api${path}</code></td>
          <td>${(meta.tags || []).join(', ')}</td>
          <td>${meta.summary || ''}</td>
        </tr>
      `)
    ).join('');

    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LastPlate Enterprise API Reference</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 32px; background: #f7f6f1; color: #19241f; }
    .wrap { max-width: 1020px; margin: 0 auto; background: #fffefa; border: 1px solid rgba(41,80,59,.14); border-radius: 16px; padding: 28px; }
    h1 { margin: 0 0 8px; color: #29503b; }
    p { color: #5d6b5b; margin: 0 0 20px; }
    .links { margin-bottom: 20px; display: flex; gap: 12px; }
    .btn { display: inline-block; padding: 8px 14px; border-radius: 8px; background: #29503b; color: #fff; text-decoration: none; font-weight: 600; font-size: 14px; }
    .btn.alt { background: #eef5eb; color: #1d3528; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e7e5dc; }
    th { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #5d6b5b; }
    .method { display: inline-block; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 11px; }
    .get { background: #e3f2e8; color: #1f5c35; }
    .post { background: #e3ecfa; color: #1d468a; }
    .patch { background: #fbf0da; color: #8c5a12; }
    .delete { background: #fbe4e4; color: #8f2222; }
    code { font-family: ui-monospace, monospace; font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>${openApiSpec.info.title} <small style="font-size:14px;color:#5d6b5b;">v${openApiSpec.info.version}</small></h1>
    <p>${openApiSpec.info.description}</p>
    <div class="links">
      <a class="btn" href="/api/docs/openapi.json">Download OpenAPI 3.1 JSON</a>
      <a class="btn alt" href="/api/health/ready">Readiness Probe</a>
      <a class="btn alt" href="/api/metrics?format=prometheus">Prometheus Metrics</a>
      <a class="btn alt" href="/">Back to App</a>
    </div>
    <table>
      <thead><tr><th>Method</th><th>Endpoint</th><th>Domain</th><th>Description</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</body>
</html>`);
  });

  return router;
}
