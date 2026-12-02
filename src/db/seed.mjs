import bcrypt from 'bcryptjs';

const SAMPLE_SHOPS = [
  {
    email: 'shop@morrowandrye.com',
    name: 'Morrow & Rye',
    slug: 'morrow-and-rye',
    plan: 'enterprise',
    stores: [
      {
        name: 'Morrow & Rye — King West',
        address: '12 King Street West',
        postalCode: 'M5H 1A1',
        lat: 43.6445,
        lng: -79.4005,
        defaultPickupBy: 'Today, 7:00 pm'
      },
      {
        name: 'Morrow & Rye — Kensington',
        address: '214 Augusta Avenue, Kensington',
        postalCode: 'M5T 2L6',
        lat: 43.6548,
        lng: -79.4012,
        defaultPickupBy: 'Today, 7:30 pm'
      }
    ]
  },
  {
    email: 'hello@littlefern.com',
    name: 'Little Fern Kitchen',
    slug: 'little-fern-kitchen',
    plan: 'growth',
    stores: [
      {
        name: 'Little Fern — Spadina',
        address: '84 Spadina Avenue',
        postalCode: 'M5V 2J2',
        lat: 43.6492,
        lng: -79.3978,
        defaultPickupBy: 'Today, 6:30 pm'
      }
    ]
  },
  {
    email: 'contact@sweethearth.com',
    name: 'Sweet Hearth Bakehouse',
    slug: 'sweet-hearth-bakehouse',
    plan: 'growth',
    stores: [
      {
        name: 'Sweet Hearth — Elm St',
        address: '45 Elm Street',
        postalCode: 'M5G 1H1',
        lat: 43.6575,
        lng: -79.3842,
        defaultPickupBy: 'Today, 7:30 pm'
      }
    ]
  },
  {
    email: 'manager@harbourbrew.ca',
    name: 'Harbour Brew Café',
    slug: 'harbour-brew-cafe',
    plan: 'growth',
    stores: [
      {
        name: 'Harbour Brew — Queens Quay',
        address: '210 Queens Quay West',
        postalCode: 'M5J 2Y7',
        lat: 43.6415,
        lng: -79.3785,
        defaultPickupBy: 'Today, 6:00 pm'
      }
    ]
  }
];

const SAMPLE_LISTINGS = [
  {
    sellerEmail: 'shop@morrowandrye.com',
    storeName: 'Morrow & Rye — King West',
    title: 'The Baker’s Closing Box',
    description: 'A mix of today’s fresh bakery favourites, packed before closing. Great for breakfast tomorrow.',
    category: 'Bakery',
    price: 8,
    originalValue: 18,
    quantity: 4,
    pickupBy: 'Today, 7:00 pm',
    address: '12 King Street West',
    image: '🥐',
    tags: ['Baked today', 'Surprise box'],
    ingredients: 'Wheat, milk, eggs. May contain nuts.'
  },
  {
    sellerEmail: 'shop@morrowandrye.com',
    storeName: 'Morrow & Rye — Kensington',
    title: 'Artisan Sourdough & Country Loaves',
    description: 'Two traditional sourdough country loaves baked this morning. Crusty, chewy, and naturally fermented.',
    category: 'Bakery',
    price: 6,
    originalValue: 14,
    quantity: 3,
    pickupBy: 'Today, 7:00 pm',
    address: '12 King Street West',
    image: '🥖',
    tags: ['Sourdough', 'Vegan friendly', 'Baked today'],
    ingredients: 'Organic unbleached wheat flour, water, natural sourdough starter, sea salt.'
  },
  {
    sellerEmail: 'hello@littlefern.com',
    storeName: 'Little Fern — Spadina',
    title: 'Garden Lunch & Green Bowl Bundle',
    description: 'Freshly prepared vegetable wraps, a seasonal grain salad, and fresh cold-pressed juice. Keep chilled and enjoy today.',
    category: 'Cafe',
    price: 7.5,
    originalValue: 17,
    quantity: 5,
    pickupBy: 'Today, 6:30 pm',
    address: '84 Spadina Avenue',
    image: '🥗',
    tags: ['Vegetarian', 'Fresh meal', 'Healthy'],
    ingredients: 'Mixed greens, roasted chickpeas, quinoa, avocado, tahini, lemon. Contains sesame.'
  },
  {
    sellerEmail: 'contact@sweethearth.com',
    storeName: 'Sweet Hearth — Elm St',
    title: 'Afternoon Sweet Treat Bag',
    description: 'Three assorted artisan cookies and two daily muffins baked this morning. Selection varies daily.',
    category: 'Bakery',
    price: 6,
    originalValue: 14,
    quantity: 4,
    pickupBy: 'Today, 7:30 pm',
    address: '45 Elm Street',
    image: '🍪',
    tags: ['Sweet treats', 'Baked today', 'Cookies'],
    ingredients: 'Wheat flour, butter, dark chocolate, brown sugar, eggs, vanilla. May contain nuts.'
  },
  {
    sellerEmail: 'manager@harbourbrew.ca',
    storeName: 'Harbour Brew — Queens Quay',
    title: 'Artisan Panini & Espresso Roast Pairing',
    description: 'Warm grilled vegetable & mozzarella ciabatta panini paired with a bag of today’s freshly roasted coffee beans.',
    category: 'Cafe',
    price: 9,
    originalValue: 20,
    quantity: 3,
    pickupBy: 'Today, 6:00 pm',
    address: '210 Queens Quay West',
    image: '☕',
    tags: ['Warm lunch', 'Gourmet', 'Coffee'],
    ingredients: 'Ciabatta bread, grilled zucchini, bell peppers, mozzarella, basil pesto. Contains dairy and gluten.'
  }
];

export function seedDatabase(db) {
  const defaultPasswordHash = bcrypt.hashSync('password123', 10);
  const now = new Date().toISOString();

  db.transaction(() => {
    const shopState = new Map();

    for (const shop of SAMPLE_SHOPS) {
      let user = db.prepare('SELECT id FROM users WHERE email = ?').get(shop.email);
      if (!user) {
        const res = db.prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
          .run(shop.name, shop.email, defaultPasswordHash, now);
        user = { id: Number(res.lastInsertRowid) };
      }

      let org = db.prepare('SELECT id FROM organizations WHERE slug = ?').get(shop.slug);
      if (!org) {
        const existingMembership = db.prepare('SELECT organization_id FROM organization_members WHERE user_id = ? LIMIT 1').get(user.id);
        if (existingMembership) {
          org = { id: existingMembership.organization_id };
        } else {
          const orgRes = db.prepare('INSERT INTO organizations (name, slug, plan, created_at) VALUES (?, ?, ?, ?)')
            .run(shop.name, shop.slug, shop.plan, now);
          org = { id: Number(orgRes.lastInsertRowid) };
        }
      }

      db.prepare(`
        INSERT OR IGNORE INTO organization_members (organization_id, user_id, role, status, created_at)
        VALUES (?, ?, 'owner', 'active', ?)
      `).run(org.id, user.id, now);

      const storesByName = new Map();
      for (const storeSpec of shop.stores) {
        let store = db.prepare('SELECT id FROM stores WHERE organization_id = ? AND name = ?').get(org.id, storeSpec.name);
        if (!store) {
          const storeRes = db.prepare(`
            INSERT INTO stores (organization_id, name, address, postal_code, lat, lng, default_pickup_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(org.id, storeSpec.name, storeSpec.address, storeSpec.postalCode, storeSpec.lat, storeSpec.lng, storeSpec.defaultPickupBy, now);
          store = { id: Number(storeRes.lastInsertRowid) };
        }
        storesByName.set(storeSpec.name, store.id);
      }

      shopState.set(shop.email, { userId: user.id, orgId: org.id, storesByName });
    }

    // Seed an example cashier for Morrow & Rye so multi-role RBAC can be demonstrated immediately
    const morrow = shopState.get('shop@morrowandrye.com');
    if (morrow) {
      let cashier = db.prepare('SELECT id FROM users WHERE email = ?').get('cashier@morrowandrye.com');
      if (!cashier) {
        const res = db.prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
          .run('Morrow Counter Staff', 'cashier@morrowandrye.com', defaultPasswordHash, now);
        cashier = { id: Number(res.lastInsertRowid) };
      }
      db.prepare(`
        INSERT OR IGNORE INTO organization_members (organization_id, user_id, role, store_id, status, created_at)
        VALUES (?, ?, 'cashier', ?, 'active', ?)
      `).run(morrow.orgId, cashier.id, morrow.storesByName.get('Morrow & Rye — King West') || null, now);
    }

    // Seed listings if missing
    for (const item of SAMPLE_LISTINGS) {
      const existing = db.prepare('SELECT id, organization_id, store_id FROM listings WHERE title = ?').get(item.title);
      const owner = shopState.get(item.sellerEmail);
      if (!owner) continue;
      const storeId = owner.storesByName.get(item.storeName) || [...owner.storesByName.values()][0] || null;

      if (!existing) {
        db.prepare(`
          INSERT INTO listings (
            seller_id, organization_id, store_id, title, description, category,
            price, original_value, quantity, pickup_by, address, image, tags, ingredients, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
        `).run(
          owner.userId,
          owner.orgId,
          storeId,
          item.title,
          item.description,
          item.category,
          item.price,
          item.originalValue,
          item.quantity,
          item.pickupBy,
          item.address,
          item.image,
          JSON.stringify(item.tags),
          item.ingredients,
          now
        );
      } else if (!existing.organization_id || !existing.store_id) {
        db.prepare('UPDATE listings SET organization_id = COALESCE(organization_id, ?), store_id = COALESCE(store_id, ?) WHERE id = ?')
          .run(owner.orgId, storeId, existing.id);
      }
    }
  })();
}
