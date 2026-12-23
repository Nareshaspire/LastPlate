function csvEscape(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createAnalyticsService({ db }) {
  function getOrganizationAnalytics(organizationId) {
    const totals = db.prepare(`
      SELECT
        COUNT(*) AS total_orders,
        COALESCE(SUM(CASE WHEN status IN ('reserved','paid','ready','picked_up') THEN total ELSE 0 END), 0) AS recovered_revenue,
        COALESCE(SUM(CASE WHEN status IN ('reserved','paid','ready','picked_up') THEN quantity ELSE 0 END), 0) AS meals_rescued,
        COALESCE(SUM(CASE WHEN status = 'picked_up' THEN 1 ELSE 0 END), 0) AS picked_up_orders,
        COALESCE(SUM(CASE WHEN status IN ('reserved','paid','ready') THEN 1 ELSE 0 END), 0) AS pending_orders,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled_orders
      FROM orders
      WHERE organization_id = ? AND status != 'created'
    `).get(organizationId);

    const listingStats = db.prepare(`
      SELECT
        COUNT(*) AS total_listings,
        COALESCE(SUM(CASE WHEN status = 'active' AND quantity > 0 THEN 1 ELSE 0 END), 0) AS active_listings,
        COALESCE(SUM(CASE WHEN status = 'active' THEN quantity ELSE 0 END), 0) AS active_inventory
      FROM listings
      WHERE organization_id = ?
    `).get(organizationId);

    const byStore = db.prepare(`
      SELECT
        s.id AS store_id,
        s.name AS store_name,
        COUNT(o.id) AS orders_count,
        COALESCE(SUM(CASE WHEN o.status IN ('reserved','paid','ready','picked_up') THEN o.total ELSE 0 END), 0) AS revenue,
        COALESCE(SUM(CASE WHEN o.status IN ('reserved','paid','ready','picked_up') THEN o.quantity ELSE 0 END), 0) AS meals
      FROM stores s
      LEFT JOIN orders o ON o.store_id = s.id AND o.status != 'created'
      WHERE s.organization_id = ?
      GROUP BY s.id, s.name
      ORDER BY revenue DESC, s.id ASC
    `).all(organizationId);

    const completedDenominator = Number(totals.picked_up_orders || 0) + Number(totals.cancelled_orders || 0);
    const fulfillmentRate = completedDenominator > 0
      ? Math.round((Number(totals.picked_up_orders) / completedDenominator) * 100)
      : 100;

    return {
      recoveredRevenue: Number(Number(totals.recovered_revenue || 0).toFixed(2)),
      mealsRescued: Number(totals.meals_rescued || 0),
      co2DivertedKg: Number((Number(totals.meals_rescued || 0) * 2.45).toFixed(1)),
      totalOrders: Number(totals.total_orders || 0),
      pickedUpOrders: Number(totals.picked_up_orders || 0),
      pendingOrders: Number(totals.pending_orders || 0),
      cancelledOrders: Number(totals.cancelled_orders || 0),
      fulfillmentRate,
      activeListings: Number(listingStats.active_listings || 0),
      totalListings: Number(listingStats.total_listings || 0),
      activeInventory: Number(listingStats.active_inventory || 0),
      byStore: byStore.map((row) => ({
        storeId: row.store_id,
        storeName: row.store_name,
        ordersCount: Number(row.orders_count || 0),
        revenue: Number(Number(row.revenue || 0).toFixed(2)),
        meals: Number(row.meals || 0)
      }))
    };
  }

  const CSV_HEADERS = ['Order ID', 'Pickup Code', 'Status', 'Store', 'Listing', 'Buyer', 'Quantity', 'Total', 'Created At', 'Verified At'];

  function formatCsvOrderRow(r) {
    return [
      r.id,
      r.pickup_code,
      r.status,
      r.store_name,
      r.listing_title,
      r.buyer_name,
      r.quantity,
      Number(r.total || 0).toFixed(2),
      r.created_at,
      r.verified_at || ''
    ].map(csvEscape).join(',');
  }

  function prepareOrdersCsvStatement(organizationId) {
    return db.prepare(`
      SELECT o.id, o.pickup_code, o.status, o.buyer_name, o.quantity, o.total,
             COALESCE(o.listing_title_snapshot, l.title) AS listing_title,
             COALESCE(s.name, 'Main') AS store_name,
             o.created_at, o.verified_at
      FROM orders o
      JOIN listings l ON l.id = o.listing_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.organization_id = ? AND o.status != 'created'
      ORDER BY o.created_at DESC
    `);
  }

  function streamOrdersCsv(organizationId, writeLine) {
    writeLine(CSV_HEADERS.join(','));
    let rowCount = 0;
    for (const r of prepareOrdersCsvStatement(organizationId).iterate(organizationId)) {
      writeLine(`\n${formatCsvOrderRow(r)}`);
      rowCount += 1;
    }
    return rowCount;
  }

  function exportOrdersCsv(organizationId) {
    const chunks = [];
    streamOrdersCsv(organizationId, (chunk) => chunks.push(chunk));
    return chunks.join('');
  }

  function getPlatformOverview() {
    const orgCount = db.prepare('SELECT COUNT(*) AS count FROM organizations').get().count;
    const storeCount = db.prepare('SELECT COUNT(*) AS count FROM stores').get().count;
    const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    const orderAgg = db.prepare(`
      SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(quantity), 0) AS meals
      FROM orders
      WHERE status IN ('reserved','paid','ready','picked_up')
    `).get();
    return {
      organizations: Number(orgCount),
      stores: Number(storeCount),
      users: Number(userCount),
      totalOrders: Number(orderAgg.orders || 0),
      grossMerchandiseValue: Number(Number(orderAgg.revenue || 0).toFixed(2)),
      mealsRescued: Number(orderAgg.meals || 0)
    };
  }

  function listOrganizationsOverview({ limit = 50, offset = 0 } = {}) {
    return db.prepare(`
      SELECT o.id, o.name, o.slug, o.plan, o.currency, o.created_at,
             (SELECT COUNT(*) FROM stores s WHERE s.organization_id = o.id) AS store_count,
             (SELECT COUNT(*) FROM organization_members m WHERE m.organization_id = o.id AND m.status = 'active') AS member_count,
             (SELECT COUNT(*) FROM listings l WHERE l.organization_id = o.id AND l.status = 'active') AS active_listings
      FROM organizations o
      ORDER BY o.id ASC
      LIMIT ? OFFSET ?
    `).all(limit, offset).map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      plan: row.plan,
      currency: row.currency,
      createdAt: row.created_at,
      storeCount: Number(row.store_count || 0),
      memberCount: Number(row.member_count || 0),
      activeListings: Number(row.active_listings || 0)
    }));
  }

  return {
    getOrganizationAnalytics,
    exportOrdersCsv,
    streamOrdersCsv,
    getPlatformOverview,
    listOrganizationsOverview
  };
}
