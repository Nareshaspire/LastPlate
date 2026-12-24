# LastPlate — Production Deployment & Operations Guide

LastPlate is a container-ready, zero-build Node.js + SQLite application. The **primary, blueprint-backed deployment target is Render** (`render.yaml`). Railway and Fly.io remain supported single-node alternatives.

---

## Option 1: Render.com (Primary — Blueprint in `render.yaml`)

[`render.yaml`](file:///home/naresh/Desktop/LastPlate/render.yaml) configures:
- **Plan:** `starter` (required for persistent disk support; Render's free tier wipes local SQLite on restart).
- **Build Command:** `npm ci --omit=dev`
- **Health Check Path:** `/api/health/ready`
- **Persistent Disk:** `lastplate-data` (1 GB) mounted at `/var/data` with `DATABASE_PATH=/var/data/lastplate.db`
- **Generated Secrets & Proxy Config:** `SESSION_SECRET` (`generateValue: true`) and `TRUST_PROXY=true`

### Deploy via Blueprint
1. Push your branch to GitHub.
2. In Render Dashboard, click **New +** → **Blueprint** and select this repository.
3. Supply required production secrets (`OPENAI_API_KEY`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, and `WEBHOOK_ENCRYPTION_KEY`) and optional map tile config (`MAP_TILE_URL`, `MAP_TILE_ATTRIBUTION`). `PAYPAL_ENV` defaults to `live` in `render.yaml` and automatically switches CSP `connect-src` to `https://api-m.paypal.com`.
4. Attach your custom domain in Render (automatic TLS/HTTPS), register the live PayPal webhook pointing to `https://<your-domain>/api/payments/webhook`, and confirm `/api/health/ready` returns `200`.
5. Schedule an off-disk daily backup cron using the `VACUUM INTO` / `.backup` commands below (Render's starter disk does not auto-snapshot SQLite).

> **Required production invariant:** `SESSION_SECRET` must be set to a strong non-default value; `src/app.mjs` throws on startup in `NODE_ENV=production` otherwise, and demo accounts are not seeded in production.

---

## Option 2: Railway.app (Alternative Single-Node Host)

A live hackathon/demo deployment may be hosted on Railway (`lastplate-production.up.railway.app`). To run production traffic on Railway:
1. Mount a **Persistent Volume** (e.g., `/var/data`) and set `DATABASE_PATH=/var/data/lastplate.db`.
2. Set `NODE_ENV=production`, `SESSION_SECRET=<strong random value>`, `TRUST_PROXY=true`, and optional API keys.
3. Configure the healthcheck path to `/api/health/ready`.

---

## Option 3: Fly.io (Docker Multi-Stage Build)

Deploy using the multi-stage [`Dockerfile`](file:///home/naresh/Desktop/LastPlate/Dockerfile) (protected by [`.dockerignore`](file:///home/naresh/Desktop/LastPlate/.dockerignore)):
```bash
fly launch --name lastplate
fly volumes create lastplate_data --size 1
fly secrets set SESSION_SECRET="$(openssl rand -hex 32)" TRUST_PROXY="true" DATABASE_PATH="/var/data/lastplate.db"
fly deploy
```

---

## SQLite Backup & Restore Runbook

Because SQLite runs in WAL mode (`busy_timeout = 5000`), never copy a live `.db` file with plain `cp` while writes are active. Use SQLite's online backup API (`VACUUM INTO` or `.backup`):

### Backup (hot, online-safe)
```bash
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
sqlite3 /var/data/lastplate.db ".backup '/var/data/backups/lastplate-${TIMESTAMP}.db'"
# or without sqlite3 CLI:
node -e "import('better-sqlite3').then(({ default: DB }) => { const db = new DB('/var/data/lastplate.db', { readonly: true }); db.exec(\"VACUUM INTO '/var/data/backups/lastplate-${TIMESTAMP}.db'\"); db.close(); })"
```
Verify integrity of the snapshot:
```bash
sqlite3 "/var/data/backups/lastplate-${TIMESTAMP}.db" "PRAGMA integrity_check;"
```
Ship backup artifacts off-disk (e.g., encrypted S3/GCS/R2 bucket) daily and retain at least 30 days.

### Restore
1. Scale down or stop the web service so no process holds `/var/data/lastplate.db` open.
2. Move the current files aside (`lastplate.db`, `lastplate.db-wal`, `lastplate.db-shm`) — do **not** leave stale `-wal`/`-shm` files behind.
3. Copy the verified backup into `/var/data/lastplate.db`.
4. Start the service and verify `GET /api/health/ready` returns `200` with the expected `schemaVersion`.

---

## Rollback Steps

1. **Before deploying:** Record the current working image/commit SHA and take a hot SQLite backup (above).
2. **Application-only rollback (no schema change):**
   - **Render:** Deploys → select the previous healthy deploy → **Rollback to this deploy**.
   - **Railway / Fly:** Redeploy the previous image tag or revert the commit on `main` and push.
   - Verify `GET /api/health/ready` returns `200` and run a smoke check against `GET /api/listings`.
3. **Rollback after a schema migration:**
   - Migrations in `src/db/migrations.mjs` are currently forward-only (no `down()` handlers).
   - Restore the pre-deploy SQLite backup (above) before rolling back the application binary.
   - Re-verify `GET /api/health/ready` reports the matching `schemaVersion`.

---

## Multi-Replica Scaling Trigger (Postgres + Redis)

LastPlate is intentionally a single-node SQLite deployment today. Migrate before running **more than 1 replica**:

| Trigger | Component to Replace | Target Architecture |
|---|---|---|
| Horizontal scaling (`replicas > 1`), write contention (`SQLITE_BUSY`), or DB > 10 GB | `src/db/client.mjs`, `src/db/migrations.mjs`, `src/db/session-store.mjs` | **PostgreSQL** (with connection pooling, e.g., PgBouncer, and `SELECT ... FOR UPDATE` inventory locks) |
| Multiple API instances sharing limits/sessions | `createRateLimiter` ([security.mjs](file:///home/naresh/Desktop/LastPlate/src/middleware/security.mjs)), `SqliteSessionStore` | **Redis** (shared rate-limit counters + session store) |
| Background jobs running on multiple pods | `setInterval` expiry sweep ([app.mjs](file:///home/naresh/Desktop/LastPlate/src/app.mjs)), fire-and-forget webhooks ([webhook.service.mjs](file:///home/naresh/Desktop/LastPlate/src/services/webhook.service.mjs)) | **Redis-backed queue** (e.g., BullMQ) or dedicated worker process with retries & dead-letter queue |
| Multi-node Prometheus scraping | In-memory counters ([metrics.mjs](file:///home/naresh/Desktop/LastPlate/src/lib/metrics.mjs)) | OpenTelemetry / StatsD exporter or per-pod scrape targets |

---

## Post-Deploy Verification Checklist

- [ ] `GET /api/health/live` and `GET /api/health/ready` return `200`.
- [ ] `GET /api/metrics` returns `401` unauthenticated (requires `platform_admin`).
- [ ] `GET /api/docs` and `GET /api/docs/openapi.json` report version `2.0.0`.
- [ ] CSP response header omits `'unsafe-inline'` in `script-src`.
- [ ] Create a test listing and run a demo/sandbox checkout end-to-end (confirming `checkoutToken` and `Idempotency-Key` flow).
