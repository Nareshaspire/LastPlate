import { z } from 'zod';
import { ForbiddenError, NotFoundError } from '../lib/errors.mjs';

export const ALLOWED_DIETARY_TAGS = ['Vegan', 'Vegetarian', 'Gluten-Free', 'Halal'];
export const CO2_KG_PER_MEAL = 2.45;

export const createListingSchema = z.object({
  title: z.string().trim().min(2).max(100),
  description: z.string().trim().min(10).max(500),
  category: z.string().trim().min(2).max(40).default('Bakery'),
  price: z.coerce.number().min(0.5).max(500),
  originalValue: z.coerce.number().min(0).max(500).default(0),
  quantity: z.coerce.number().int().min(1).max(100),
  pickupBy: z.string().trim().min(3).max(60).default('Today, 7:00 pm'),
  address: z.string().trim().min(3).max(200),
  image: z.string().trim().max(8).default('🥖'),
  tags: z.array(z.string().trim().max(24)).max(4).default([]),
  dietary: z.array(z.enum(ALLOWED_DIETARY_TAGS)).max(4).default([]),
  ingredients: z.string().trim().max(250).default('Ask the shop directly about ingredients and allergens.'),
  storeId: z.coerce.number().int().min(1).optional()
});

export const updateListingSchema = z.object({
  title: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().min(10).max(500).optional(),
  category: z.string().trim().min(2).max(40).optional(),
  price: z.coerce.number().min(0.5).max(500).optional(),
  originalValue: z.coerce.number().min(0).max(500).optional(),
  quantity: z.coerce.number().int().min(0).max(100).optional(),
  pickupBy: z.string().trim().min(3).max(60).optional(),
  address: z.string().trim().min(3).max(200).optional(),
  image: z.string().trim().max(8).optional(),
  tags: z.array(z.string().trim().max(24)).max(4).optional(),
  dietary: z.array(z.enum(ALLOWED_DIETARY_TAGS)).max(4).optional(),
  ingredients: z.string().trim().max(250).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  storeId: z.coerce.number().int().min(1).optional()
}).refine((val) => Object.keys(val).length > 0, {
  message: 'No valid fields to update.'
});

export function parseTags(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.slice(0, 4).map(String);
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.slice(0, 4).map(String) : [];
  } catch {
    return String(value).split(',').map((part) => part.trim()).filter(Boolean).slice(0, 4);
  }
}

function isSafeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/images/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getListingPhoto(row) {
  if (row.image_url && isSafeImageUrl(row.image_url)) return row.image_url.trim();
  const t = `${row.title || ''} ${row.category || ''}`.toLowerCase();
  if (t.includes('closing box') || t.includes('croissant') || t.includes('favourite')) {
    return 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=720&q=80';
  }
  if (t.includes('sourdough') || t.includes('loaf') || t.includes('loaves') || t.includes('bread')) {
    return 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=720&q=80';
  }
  if (t.includes('salad') || t.includes('bowl') || t.includes('lunch') || t.includes('green') || t.includes('garden')) {
    return 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=720&q=80';
  }
  if (t.includes('cookie') || t.includes('sweet') || t.includes('treat') || t.includes('muffin') || t.includes('bake')) {
    return 'https://images.unsplash.com/photo-1499636136210-6f4ee915583e?auto=format&fit=crop&w=720&q=80';
  }
  if (t.includes('panini') || t.includes('sandwich') || t.includes('ciabatta')) {
    return 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=720&q=80';
  }
  if (t.includes('coffee') || t.includes('espresso') || t.includes('cafe')) {
    return 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=720&q=80';
  }
  return 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=720&q=80';
}

function getListingCoords(row) {
  if (Number.isFinite(Number(row.store_lat)) && Number.isFinite(Number(row.store_lng)) && row.store_lat !== null) {
    return { lat: Number(row.store_lat), lng: Number(row.store_lng) };
  }
  const addr = `${row.address || ''} ${row.shop_name || ''} ${row.title || ''}`.toLowerCase();
  if (addr.includes('king') || addr.includes('morrow')) return { lat: 43.6445, lng: -79.4005 };
  if (addr.includes('spadina') || addr.includes('forno')) return { lat: 43.6492, lng: -79.3978 };
  if (addr.includes('elm') || addr.includes('little moss')) return { lat: 43.6575, lng: -79.3842 };
  if (addr.includes('queens quay') || addr.includes('harbour') || addr.includes('field & ferry')) return { lat: 43.6415, lng: -79.3785 };
  if (addr.includes('kensington') || addr.includes('market')) return { lat: 43.6548, lng: -79.4012 };
  const idNum = Number(row.id) || 1;
  const offsets = [
    { lat: 43.6485, lng: -79.3850 },
    { lat: 43.6510, lng: -79.3920 },
    { lat: 43.6460, lng: -79.4040 },
    { lat: 43.6550, lng: -79.3790 },
    { lat: 43.6430, lng: -79.3890 }
  ];
  return offsets[idNum % offsets.length];
}

function parseDietaryTags(raw) {
  if (!raw) return [];
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return [];
    }
  }
  const allowed = new Set(ALLOWED_DIETARY_TAGS);
  return [...new Set(list.map(String).filter((tag) => allowed.has(tag)))];
}

export function serializeListing(row) {
  const originalValue = Number(row.original_value ?? row.originalValue ?? 0);
  const price = Number(row.price || 0);
  const discountPercent = (originalValue > price && originalValue > 0)
    ? Math.round(((originalValue - price) / originalValue) * 100)
    : 0;
  const coords = getListingCoords(row);
  // Only expose merchant-declared dietary tags; never infer Halal/Vegetarian/Vegan from keywords.
  const dietary = parseDietaryTags(row.dietary_tags ?? row.dietary);

  const ratingCount = Number(row.org_rating_count || 0);
  const positiveCount = Number(row.org_positive_count || 0);
  const positivePercent = ratingCount >= 3 ? Math.round((positiveCount / ratingCount) * 100) : null;

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    shop: row.org_name || row.shop_name || row.shop || 'Local shop',
    storeName: row.store_name || row.org_name || row.shop_name || 'Local shop',
    sellerId: row.seller_id ?? row.sellerId ?? null,
    organizationId: row.organization_id ?? null,
    storeId: row.store_id ?? null,
    category: row.category || 'Bakery',
    quantity: Number(row.quantity || 0),
    originalValue,
    price,
    discountPercent,
    pickupBy: row.pickup_by || row.pickupBy || 'Today, 7:00 pm',
    address: row.address || row.store_address || '',
    distance: null,
    lat: coords.lat,
    lng: coords.lng,
    dietary,
    image: row.image || '🥖',
    imageUrl: getListingPhoto(row),
    rating: null,
    reviews: null,
    ratingCount,
    positivePercent,
    estimatedCo2Kg: CO2_KG_PER_MEAL,
    co2Saved: `${CO2_KG_PER_MEAL} kg`,
    tags: parseTags(row.tags),
    ingredients: row.ingredients || 'Ask the shop directly about ingredients and allergens.',
    active: row.status === 'active',
    status: row.status || 'active',
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

const BASE_LISTING_SELECT = `
  SELECT l.*,
         u.name AS shop_name,
         o.name AS org_name,
         s.name AS store_name,
         s.address AS store_address,
         s.lat AS store_lat,
         s.lng AS store_lng,
         COALESCE(rt.rating_count, 0) AS org_rating_count,
         COALESCE(rt.positive_count, 0) AS org_positive_count
  FROM listings l
  JOIN users u ON u.id = l.seller_id
  LEFT JOIN organizations o ON o.id = l.organization_id
  LEFT JOIN stores s ON s.id = l.store_id
  LEFT JOIN (
    SELECT organization_id,
           COUNT(*) AS rating_count,
           SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS positive_count
    FROM order_ratings
    GROUP BY organization_id
  ) rt ON rt.organization_id = l.organization_id
`;

const repostListingSchema = z.object({
  price: z.coerce.number().min(0.5).max(500).optional(),
  originalValue: z.coerce.number().min(0).max(500).optional(),
  quantity: z.coerce.number().int().min(1).max(100).optional(),
  pickupBy: z.string().trim().min(3).max(60).optional()
});

export function createListingService({ db, audit, webhooks }) {
  function listPublic({ category, dietary, q, organizationId, storeId, limit = 50, offset = 0 } = {}) {
    const conditions = ["l.status = 'active'", 'l.quantity > 0'];
    const params = [];

    if (category && category !== 'All') {
      conditions.push('l.category = ?');
      params.push(category);
    }
    if (organizationId) {
      conditions.push('l.organization_id = ?');
      params.push(Number(organizationId));
    }
    if (storeId) {
      conditions.push('l.store_id = ?');
      params.push(Number(storeId));
    }
    if (q) {
      const term = `%${String(q).trim().toLowerCase()}%`;
      conditions.push('(LOWER(l.title) LIKE ? OR LOWER(l.description) LIKE ? OR LOWER(COALESCE(o.name, u.name)) LIKE ?)');
      params.push(term, term, term);
    }

    const rows = db.prepare(`
      ${BASE_LISTING_SELECT}
      WHERE ${conditions.join(' AND ')}
      ORDER BY l.created_at DESC
    `).all(...params);

    let items = rows.map(serializeListing);
    if (dietary && dietary !== 'all') {
      items = items.filter((item) => item.dietary.includes(dietary));
    }
    return items.slice(offset, offset + limit);
  }

  function getById(id) {
    const row = db.prepare(`${BASE_LISTING_SELECT} WHERE l.id = ?`).get(Number(id));
    if (!row) throw new NotFoundError('Listing not found.');
    return serializeListing(row);
  }

  function listForOrganization(auth) {
    const orgId = auth.activeOrg.id;
    const storeScope = auth.activeOrg.storeId;
    const rows = storeScope
      ? db.prepare(`${BASE_LISTING_SELECT} WHERE l.organization_id = ? AND l.store_id = ? ORDER BY l.created_at DESC`).all(orgId, storeScope)
      : db.prepare(`${BASE_LISTING_SELECT} WHERE l.organization_id = ? ORDER BY l.created_at DESC`).all(orgId);
    return rows.map(serializeListing);
  }

  function create(auth, payload) {
    const data = createListingSchema.parse(payload || {});
    const orgId = auth.activeOrg.id;

    let storeId = data.storeId || auth.activeOrg.storeId || null;
    if (storeId) {
      const store = db.prepare('SELECT id, address FROM stores WHERE id = ? AND organization_id = ?').get(storeId, orgId);
      if (!store) throw new ForbiddenError('Selected store does not belong to your organization.');
    } else {
      const firstStore = db.prepare('SELECT id FROM stores WHERE organization_id = ? ORDER BY id ASC LIMIT 1').get(orgId);
      storeId = firstStore?.id || null;
    }

    const sellerId = auth.user.id || db.prepare(`
      SELECT user_id FROM organization_members WHERE organization_id = ? AND role = 'owner' LIMIT 1
    `).get(orgId)?.user_id;

    const now = new Date().toISOString();
    const res = db.prepare(`
      INSERT INTO listings (
        seller_id, organization_id, store_id, title, description, category,
        price, original_value, quantity, pickup_by, address, image, tags, dietary_tags, ingredients, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      sellerId,
      orgId,
      storeId,
      data.title,
      data.description,
      data.category,
      Number(data.price),
      Number(data.originalValue),
      Number(data.quantity),
      data.pickupBy,
      data.address,
      data.image,
      JSON.stringify(data.tags),
      JSON.stringify([...new Set(data.dietary || [])]),
      data.ingredients,
      now,
      now
    );

    const listing = getById(Number(res.lastInsertRowid));
    audit.record({
      organizationId: orgId,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'listing.created',
      resourceType: 'listing',
      resourceId: listing.id,
      metadata: { title: listing.title, storeId: listing.storeId, price: listing.price, quantity: listing.quantity }
    });
    webhooks.emit(orgId, 'listing.created', { listing });
    return listing;
  }

  function update(auth, id, payload) {
    const listingId = Number(id);
    const existing = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId);
    if (!existing) throw new NotFoundError('Listing not found.');

    const isSameOrg = existing.organization_id
      ? Number(existing.organization_id) === Number(auth.activeOrg.id)
      : Number(existing.seller_id) === Number(auth.user.id);

    if (!isSameOrg) {
      throw new ForbiddenError('You can only edit listings in your active organization.');
    }
    if (auth.activeOrg.storeId && existing.store_id && Number(existing.store_id) !== Number(auth.activeOrg.storeId)) {
      throw new ForbiddenError('Your role is scoped to a different store location.');
    }

    const data = updateListingSchema.parse(payload || {});
    const patch = {};
    if (data.title !== undefined) patch.title = data.title;
    if (data.description !== undefined) patch.description = data.description;
    if (data.category !== undefined) patch.category = data.category;
    if (data.price !== undefined) patch.price = data.price;
    if (data.originalValue !== undefined) patch.original_value = data.originalValue;
    if (data.quantity !== undefined) patch.quantity = data.quantity;
    if (data.pickupBy !== undefined) patch.pickup_by = data.pickupBy;
    if (data.address !== undefined) patch.address = data.address;
    if (data.image !== undefined) patch.image = data.image;
    if (data.tags !== undefined) patch.tags = JSON.stringify(data.tags);
    if (data.dietary !== undefined) patch.dietary_tags = JSON.stringify([...new Set(data.dietary)]);
    if (data.ingredients !== undefined) patch.ingredients = data.ingredients;
    if (data.status !== undefined) patch.status = data.status;
    if (data.storeId !== undefined) {
      const store = db.prepare('SELECT id FROM stores WHERE id = ? AND organization_id = ?').get(data.storeId, auth.activeOrg.id);
      if (!store) throw new ForbiddenError('Store does not belong to your organization.');
      patch.store_id = data.storeId;
    }
    patch.updated_at = new Date().toISOString();

    const entries = Object.entries(patch);
    const setParts = entries.map(([key]) => `${key} = ?`).join(', ');
    db.prepare(`UPDATE listings SET ${setParts} WHERE id = ?`).run(...entries.map(([, val]) => val), listingId);

    const updated = getById(listingId);
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'listing.updated',
      resourceType: 'listing',
      resourceId: listingId,
      metadata: { fields: Object.keys(data), status: updated.status }
    });
    webhooks.emit(auth.activeOrg.id, 'listing.updated', { listing: updated });
    return updated;
  }

  function repost(auth, id, payload = {}) {
    const sourceId = Number(id);
    const existing = db.prepare('SELECT * FROM listings WHERE id = ?').get(sourceId);
    if (!existing) throw new NotFoundError('Listing not found.');

    const isSameOrg = existing.organization_id
      ? Number(existing.organization_id) === Number(auth.activeOrg.id)
      : Number(existing.seller_id) === Number(auth.user.id);

    if (!isSameOrg) {
      throw new ForbiddenError('You can only repost listings in your active organization.');
    }
    if (auth.activeOrg.storeId && existing.store_id && Number(existing.store_id) !== Number(auth.activeOrg.storeId)) {
      throw new ForbiddenError('Your role is scoped to a different store location.');
    }

    const overrides = repostListingSchema.parse(payload || {});
    const store = existing.store_id
      ? db.prepare('SELECT default_pickup_by, address FROM stores WHERE id = ? AND organization_id = ?').get(existing.store_id, auth.activeOrg.id)
      : null;

    const tags = parseTags(existing.tags);
    const dietary = parseDietaryTags(existing.dietary_tags);
    const defaultQty = Number(existing.quantity) >= 1 ? Number(existing.quantity) : 4;
    const now = new Date().toISOString();
    const sellerId = auth.user.id || existing.seller_id;

    const res = db.prepare(`
      INSERT INTO listings (
        seller_id, organization_id, store_id, title, description, category,
        price, original_value, quantity, pickup_by, address, image, image_url,
        tags, dietary_tags, ingredients, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      sellerId,
      auth.activeOrg.id,
      existing.store_id || null,
      existing.title,
      existing.description,
      existing.category || 'Bakery',
      Number(overrides.price ?? existing.price),
      Number(overrides.originalValue ?? existing.original_value ?? 0),
      Number(overrides.quantity ?? defaultQty),
      overrides.pickupBy || store?.default_pickup_by || existing.pickup_by || 'Today, 7:00 pm',
      existing.address || store?.address || '',
      existing.image || '🥖',
      existing.image_url || null,
      JSON.stringify(tags),
      JSON.stringify(dietary),
      existing.ingredients || 'Ask the shop directly about ingredients and allergens.',
      now,
      now
    );

    const listing = getById(Number(res.lastInsertRowid));
    audit.record({
      organizationId: auth.activeOrg.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'listing.reposted',
      resourceType: 'listing',
      resourceId: listing.id,
      metadata: { sourceListingId: sourceId, title: listing.title, price: listing.price, quantity: listing.quantity }
    });
    webhooks.emit(auth.activeOrg.id, 'listing.created', { listing });
    return listing;
  }

  function remove(auth, id) {
    return update(auth, id, { status: 'inactive' });
  }

  return {
    listPublic,
    getById,
    listForOrganization,
    create,
    update,
    repost,
    remove
  };
}
