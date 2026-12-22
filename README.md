# LastPlate 🌿

> **Primary Deployment Blueprint:** [render.yaml](file:///home/naresh/Desktop/LastPlate/render.yaml) (Render Starter with persistent SQLite disk).  
> **Alternative Demo Deployment:** [lastplate-production.up.railway.app](https://lastplate-production.up.railway.app/) (see [DEPLOYMENT.md](file:///home/naresh/Desktop/LastPlate/DEPLOYMENT.md) for Railway, Fly.io, backups, rollback, and scaling triggers).

A multi-tenant, AI-assisted surplus-food marketplace connecting neighbourhood bakeries, cafés, and multi-location food merchants with local eaters to rescue unsold fresh food before closing.

## Enterprise Architecture & Capabilities

- **Modular Backend (`src/`):** Layered Express + SQLite (`better-sqlite3` WAL) architecture with Zod-validated environment configuration, versioned database migrations (`schema_migrations`), persistent SQLite session storage (`sessions`), and graceful `SIGTERM`/`SIGINT` shutdown.
- **Multi-Tenancy & RBAC:** Organizations, multiple store locations (`stores`), and scoped team roles (`owner`, `manager`, `cashier`, plus `platform_admin`) enforced at the API layer and surfaced in the Enterprise Merchant Console.
- **Transactional Order Engine:** Atomic inventory reservations, `Idempotency-Key` request replay protection, PayPal Sandbox/Live checkout capture with automatic rollback, background TTL expiration of abandoned checkouts, pickup-code verification, and CSV export with formula-injection protection.
- **Security & Compliance:** Brute-force account lockout after 5 failed logins, CSP/HSTS/security headers, cross-origin state-change protection, tiered rate limiting, scoped POS API keys (`lp_live_...`), HMAC-SHA256 signed outbound webhooks, and an immutable organization audit log (`audit_logs`).
- **Observability & API Docs:** `X-Request-Id` correlation, structured JSON logs with secret redaction, `/api/health/live` & `/api/health/ready` probes, Prometheus & JSON metrics at `/api/metrics`, and OpenAPI 3.1 docs at `/api/docs`.
- **AI Listing & Discovery:** OpenAI Responses API (with Chat Completions and local ranking fallbacks), structured JSON outputs, active-inventory filtering, and allergy safety guards.

## Run locally

Requires Node.js 20 or newer (Node 22 recommended).

```bash
cp .env.example .env
# fill in your private values in .env
npm install
npm start
```

Then open:
- **Marketplace & Merchant Console:** http://localhost:3000
- **Interactive API Docs:** http://localhost:3000/api/docs
- **Readiness Probe:** http://localhost:3000/api/health/ready

### Demo Merchant Accounts (Local / Non-Production Seed Only)
Demo seeding is automatically skipped when `NODE_ENV=production`.
- **Owner (multi-store):** `shop@morrowandrye.com` / `password123`
- **Cashier (store-scoped POS):** `cashier@morrowandrye.com` / `password123`

## Testing & Operations CLI

```bash
npm ci
npm test
npm run admin:promote -- owner@example.com   # grant platform_admin (add --revoke to remove)
npm run db:backup -- ./backups/snap.db      # hot online-safe SQLite backup + integrity check
```

## Environment variables

```dotenv
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-4o-mini
PAYPAL_CLIENT_ID=your_paypal_sandbox_client_id
PAYPAL_CLIENT_SECRET=your_paypal_sandbox_secret
PAYPAL_ENV=sandbox
CURRENCY=CAD
PORT=3000
DATABASE_PATH=./lastplate.db
SESSION_SECRET=a-long-random-secret
WEBHOOK_ENCRYPTION_KEY=optional-dedicated-secret-for-webhook-encryption
LOG_LEVEL=info
ORDER_RESERVATION_TTL_MINUTES=15
TRUST_PROXY=false
```

- `SESSION_SECRET` **must** be set to a non-default value in production (startup throws otherwise).
- `WEBHOOK_ENCRYPTION_KEY` is optional; if omitted, webhook secrets are encrypted using keys derived from `SESSION_SECRET`.
- `OPENAI_API_KEY` is optional; without it, local deterministic drafting and query ranking fallbacks are used.
- `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` are optional; without them, instant demo reservations are used.
- Keep `.env` private and do not commit it to Git.

## Attributions & Credits

- **Libraries:** Express, `better-sqlite3`, `bcryptjs`, `express-session`, Zod, and Leaflet (loaded with SRI from `unpkg.com`).
- **Map data & tiles:** © OpenStreetMap contributors.
- **Typography & imagery:** Google Fonts (`Newsreader`, `Plus Jakarta Sans`, `DM Sans`, `Manrope`) and sample food photography from Unsplash.
- **Integrations:** PayPal Checkout SDK / REST API (optional) and OpenAI Responses / Chat Completions API (optional).
- **Design principles:** Adapted from Joshua Porter's *Principles of User Interface Design* and *Principles of Product Design*, with quotes from Paul Rand and Charles Eames (see [DESIGN_PRINCIPLES.md](file:///home/naresh/Desktop/LastPlate/DESIGN_PRINCIPLES.md)).

## License

MIT.
