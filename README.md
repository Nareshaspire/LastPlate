# LastPlate 🌿

> **Primary Deployment Blueprint:** [render.yaml](file:///home/naresh/Desktop/LastPlate/render.yaml) (Render Starter with persistent SQLite disk).  
> **Alternative Demo Deployment:** [lastplate-production.up.railway.app](https://lastplate-production.up.railway.app/) (see [DEPLOYMENT.md](file:///home/naresh/Desktop/LastPlate/DEPLOYMENT.md) for Railway, Fly.io, backups, rollback, and scaling triggers).  
> **Verification:** 28/28 automated tests · 0 production CVEs (`npm audit --omit=dev`) · ~24.5 KB gzipped CSS/JS shell · CI runs `npm ci`, audit, coverage, and `docker build`.

## Why · What · How

- **Why:** At closing time, local bakeries and cafés routinely discard unsold fresh food because listing items one by one takes too long and counter markdowns only reach people already inside.
- **What:** Three clear concepts — **Surplus Bundle** (time-bounded inventory with merchant-declared dietary tags), **Pickup Pass** (single-use ISO/IEC 18004 QR ticket, no buyer account required), and **Follow** (org-keyed in-app drop alerts).
- **How:** Zero-build Node.js 22 ESM + Express 4 + SQLite WAL (`better-sqlite3`) + native ES-module PWA (~24.5 KB combined gzipped CSS/JS shell), with optional PayPal Checkout and OpenAI discovery/drafting.

## Trust Boundaries & Order State Machine

```mermaid
flowchart LR
  Buyer["Buyer Browser (Offline PWA)"]
  Merchant["Merchant Console / POS"]
  Gate["Express Gate: Origin + CSP + Rate Limit + Idempotency"]
  API["Service Layer (Node 22 ESM)"]
  DB[("SQLite WAL (Atomic State)")]
  Ext["External APIs (PayPal / OpenAI / HMAC Webhooks)"]

  Buyer --> Gate
  Merchant --> Gate
  Gate --> API
  API --> DB
  API -->|"128-bit SSRF Guard + PayPal-Request-Id"| Ext
```

```mermaid
stateDiagram-v2
  [*] --> reserved: Demo / Direct Order
  [*] --> created: PayPal Checkout
  created --> capturing: captureCheckout() lock
  created --> expired: TTL sweep (restores stock)
  capturing --> paid: COMPLETED + amount verified
  capturing --> manual_review: Post-capture amount mismatch
  capturing --> created: Transient failure
  paid --> ready: Merchant marks ready
  paid --> picked_up: QR verify (single-use)
  paid --> refund_pending: Cancel lock (blocks verify)
  refund_pending --> cancelled: Refund ok (restores stock)
  refund_pending --> paid: Refund failed
  ready --> picked_up: QR verify
  reserved --> picked_up: QR verify
  reserved --> cancelled: Restores stock
  ready --> cancelled: Restores stock
```

## Key Risk → Fallback Pairs

| Risk | Implemented Fallback |
| --- | --- |
| **Concurrent `quantity: 1` oversell** | Atomic SQLite `UPDATE ... WHERE status = 'active' AND quantity >= ?` (`409` loser). |
| **Mid-capture expiry / crash / refund race** | `'capturing'` and `'refund_pending'` state locks, `PayPal-Request-Id`, and webhook recovery via `custom_id`. |
| **OpenAI outage or allergy query** | Hard safety refusal on allergy/medical prompts + deterministic local drafting and ranking fallbacks. |
| **Spotty mobile connectivity** | Service Worker `lastplate-api-v1` network-first cache for public `/api/listings` & `/api/config` + `#offline-banner` + `Cached` pill. |
| **Outbound webhook SSRF** | 128-bit IPv6/NAT64/6to4/Teredo/IANA blocklist, trailing-dot stripping, `redirect: 'error'`, and AES-256-GCM encrypted secrets. |

## Core Capabilities

- **Multi-Tenancy & RBAC:** Organizations, multiple store locations (`stores`), and scoped team roles (`owner`, `manager`, `cashier`, plus `platform_admin`) enforced at the API layer.
- **Security & Observability:** Brute-force lockout, dummy `bcrypt` timing guard, strict `script-src` CSP, `COOP: same-origin-allow-popups`, `CORP: same-origin`, HSTS in production, `__Host-lp.sid` session cookies, CSV formula-injection escaping, `X-Request-Id` logs with secret redaction, `/api/health/live`, `/api/health/ready`, bounded `/api/metrics`, and OpenAPI 3.1 docs at `/api/docs`.
- **Known MVP Limits (before multi-replica scale):** Guest identity currently uses a client-generated `X-Client-Id` header (planned upgrade: signed `HttpOnly` `__Host-lp.guest` cookie), outbound webhooks validate DNS before `fetch()` without socket IP pinning, and horizontal scaling past 1 node requires migrating to Postgres + Redis (see [DEPLOYMENT.md](file:///home/naresh/Desktop/LastPlate/DEPLOYMENT.md)).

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

### 90-Second Demo Script (Happy Path + Edge Cases)
1. Browse listings and note explicit merchant-declared dietary tags (no guessed `Halal` or fabricated ratings).
2. Ask the AI bar *"nut-free for severe allergy"* — verify it refuses medical/allergy guarantees.
3. Reserve a bundle and display the ISO/IEC 18004 QR pickup pass.
4. Sign in as `cashier@morrowandrye.com` / `password123`, redeem the pickup code (`picked_up`), then submit the same code again (`409` replay blocked).
5. Switch Chrome DevTools **Network → Offline** and reload — verify `#offline-banner` and `Cached` pills appear while `/api/orders/mine` stays network-only.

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
PAYPAL_WEBHOOK_ID=optional_paypal_webhook_id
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
