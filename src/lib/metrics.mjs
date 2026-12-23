const MAX_HTTP_METRIC_KEYS = 500;
const escapePromLabel = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

export function createMetrics() {
  const startedAt = Date.now();
  const counters = {
    httpRequestsTotal: new Map(),
    ordersCreated: 0,
    ordersPaid: 0,
    ordersPickedUp: 0,
    ordersCancelled: 0,
    ordersExpired: 0,
    aiRequestsTotal: 0,
    aiFallbackTotal: 0,
    authFailuresTotal: 0,
    authLockoutsTotal: 0,
    webhookDeliveriesTotal: 0,
    webhookFailuresTotal: 0
  };
  const durationBuckets = [10, 25, 50, 100, 250, 500, 1000, 2500];
  const durationCounts = new Array(durationBuckets.length + 1).fill(0);
  let durationSumMs = 0;
  let durationTotal = 0;

  return {
    recordHttpRequest(method, route, statusCode, durationMs) {
      const statusClass = `${Math.floor(statusCode / 100)}xx`;
      const rawKey = `${method}|${route}|${statusClass}`;
      const key = counters.httpRequestsTotal.has(rawKey) || counters.httpRequestsTotal.size < MAX_HTTP_METRIC_KEYS
        ? rawKey
        : `${method}|other|${statusClass}`;
      counters.httpRequestsTotal.set(key, (counters.httpRequestsTotal.get(key) || 0) + 1);

      durationTotal += 1;
      durationSumMs += durationMs;
      let placed = false;
      for (let i = 0; i < durationBuckets.length; i += 1) {
        if (durationMs <= durationBuckets[i]) {
          durationCounts[i] += 1;
          placed = true;
          break;
        }
      }
      if (!placed) durationCounts[durationCounts.length - 1] += 1;
    },

    increment(name, amount = 1) {
      if (Object.hasOwn(counters, name) && typeof counters[name] === 'number') {
        counters[name] += amount;
      }
    },

    getSnapshot() {
      const httpByRoute = {};
      for (const [key, count] of counters.httpRequestsTotal.entries()) {
        httpByRoute[key] = count;
      }
      return {
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        httpRequestsTotal: durationTotal,
        httpAvgLatencyMs: durationTotal ? Number((durationSumMs / durationTotal).toFixed(2)) : 0,
        httpByRoute,
        orders: {
          created: counters.ordersCreated,
          paid: counters.ordersPaid,
          pickedUp: counters.ordersPickedUp,
          cancelled: counters.ordersCancelled,
          expired: counters.ordersExpired
        },
        ai: {
          requests: counters.aiRequestsTotal,
          fallbacks: counters.aiFallbackTotal
        },
        auth: {
          failures: counters.authFailuresTotal,
          lockouts: counters.authLockoutsTotal
        },
        webhooks: {
          deliveries: counters.webhookDeliveriesTotal,
          failures: counters.webhookFailuresTotal
        },
        memoryBytes: process.memoryUsage().rss
      };
    },

    renderPrometheus() {
      const lines = [
        '# HELP lastplate_uptime_seconds Process uptime in seconds',
        '# TYPE lastplate_uptime_seconds gauge',
        `lastplate_uptime_seconds ${Math.round((Date.now() - startedAt) / 1000)}`,
        '# HELP lastplate_http_requests_total Total HTTP requests processed',
        '# TYPE lastplate_http_requests_total counter'
      ];
      for (const [key, count] of counters.httpRequestsTotal.entries()) {
        const [method, route, statusClass] = key.split('|');
        lines.push(`lastplate_http_requests_total{method="${escapePromLabel(method)}",route="${escapePromLabel(route)}",status_class="${escapePromLabel(statusClass)}"} ${count}`);
      }
      lines.push('# HELP lastplate_http_request_duration_ms HTTP request latency histogram');
      lines.push('# TYPE lastplate_http_request_duration_ms histogram');
      let cumulative = 0;
      for (let i = 0; i < durationBuckets.length; i += 1) {
        cumulative += durationCounts[i];
        lines.push(`lastplate_http_request_duration_ms_bucket{le="${durationBuckets[i]}"} ${cumulative}`);
      }
      cumulative += durationCounts[durationCounts.length - 1];
      lines.push(`lastplate_http_request_duration_ms_bucket{le="+Inf"} ${cumulative}`);
      lines.push(`lastplate_http_request_duration_ms_sum ${durationSumMs.toFixed(2)}`);
      lines.push(`lastplate_http_request_duration_ms_count ${durationTotal}`);

      const scalarCounters = [
        ['lastplate_orders_created_total', counters.ordersCreated],
        ['lastplate_orders_paid_total', counters.ordersPaid],
        ['lastplate_orders_picked_up_total', counters.ordersPickedUp],
        ['lastplate_orders_cancelled_total', counters.ordersCancelled],
        ['lastplate_orders_expired_total', counters.ordersExpired],
        ['lastplate_ai_requests_total', counters.aiRequestsTotal],
        ['lastplate_ai_fallbacks_total', counters.aiFallbackTotal],
        ['lastplate_auth_failures_total', counters.authFailuresTotal],
        ['lastplate_auth_lockouts_total', counters.authLockoutsTotal]
      ];
      for (const [metric, value] of scalarCounters) {
        lines.push(`# TYPE ${metric} counter`);
        lines.push(`${metric} ${value}`);
      }
      return `${lines.join('\n')}\n`;
    }
  };
}
