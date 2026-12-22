# Changelog

## 2.0.0 — 2026-12-22
### Architecture, Modularity & MIT 6.170 Remediation
- Extracted `ROLE_PERMISSIONS` into `src/lib/permissions.mjs` and shared `slugify` / `CLIENT_ID_PATTERN` helpers into `src/lib/validators.mjs` (eliminates `service → middleware` coupling).
- Extracted `src/services/alerts.service.mjs` and `analyticsService.listOrganizationsOverview()` (zero SQL in route handlers outside the `/health/ready` ping; camelCase JSON on `/api/admin/organizations`).
- Upgraded `public/js/qr.js` to a real single-block ISO/IEC 18004 encoder (`V1-M`, `V2-M`, `V3-L`, `V4-L`) with dynamic RS/BCH math; `public/flyer.js` now reuses it as an ES module so printed table-tent QRs are genuinely scannable.
- Extracted Merchant Console views and delegated actions into `public/js/seller-console.js`.
- Added `Sec-Fetch-Site: cross-site` CSRF guard, `__Host-lp.sid` secure session cookie naming in production, and `Location` headers on all `201 Created` resource endpoints.
- Added extension-aware SPA fallback (`404` for missing static assets), explicit static `Cache-Control` / `etag` rules, `Vary: Accept` on `/api/metrics`, `last_used_at` write throttling on safe methods, `AbortController` timeout + JSON `Content-Type` check in `api()`, query-param `DELETE /api/alerts?shop=`, `BarcodeDetector` graceful fallback, `<noscript>` banner, map-unavailable fallback, externalized `flyer.css`/`docs.css`, and `README.md` attributions.
- Applied UI & Product Design Principles (`DESIGN_PRINCIPLES.md`), calm cards, progressive disclosure, live `#results-status`, contextual zero states, in-place countdown updates, semantic status pills, and `:focus-visible` / `prefers-reduced-motion` support.

### Security, Reliability & Operations (prior 2.0.0 commits)
- Multi-tenant RBAC, transactional reservations, signed `checkoutToken` capture, `Idempotency-Key`, brute-force lockout, SQLite session store, encrypted (`enc:v1`) SSRF-guarded webhooks with retries/deliveries API, scoped API keys, audit logs, and OpenAPI 3.1 (51/51 routes).
- Server-persisted buyer pickup history (`/api/orders/mine`) and drop alerts (`/api/alerts`) via migration v3.
- Upgraded `zod` to `^4.6.7` (`GHSA-mrhx-c7xc-m3w5`, 0 production audit vulnerabilities).
- Strict `script-src` CSP with zero inline handlers across `app.js`, `index.html`, and `flyer.html`; `sw.js` skips cross-origin/non-GET fetches.
- Added `.dockerignore`, Render persistent disk blueprint (`render.yaml`), CI checks (`npm ci`, `npm audit --omit=dev`, coverage, `docker build`), `admin:promote` CLI, and `db:backup` CLI.

## 0.1.0
- Initial hackathon surplus-food marketplace prototype.
