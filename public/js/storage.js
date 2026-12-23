import { api } from './utils.js';

export function getBuyerPickups() {
  try {
    const data = localStorage.getItem('lastplate_pickups');
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

export function saveBuyerPickup(order) {
  try {
    const list = getBuyerPickups();
    const filtered = list.filter((item) => item.pickupCode !== order.pickupCode);
    filtered.unshift(order);
    localStorage.setItem('lastplate_pickups', JSON.stringify(filtered.slice(0, 30)));
  } catch (e) {
    console.error('Could not save pickup to localStorage:', e);
  }
}

export async function syncBuyerPickups() {
  try {
    const { orders } = await api('/api/orders/mine');
    if (Array.isArray(orders)) {
      const normalized = orders.map((o) => ({
        id: o.id,
        pickupCode: o.pickupCode,
        title: o.title || o.listingTitle || 'Surplus bundle',
        shop: o.shop || o.storeName || 'Local shop',
        address: o.address || 'See shop for location',
        pickupBy: o.pickupBy || 'Today before closing',
        quantity: o.quantity || 1,
        price: o.total || 0,
        status: o.status,
        demo: Boolean(o.demo),
        rating: o.rating != null ? Number(o.rating) : null,
        createdAt: o.createdAt
      }));
      localStorage.setItem('lastplate_pickups', JSON.stringify(normalized));
      return normalized;
    }
  } catch {
    // Fall back to local cache when offline
  }
  return getBuyerPickups();
}

export function getFavoriteShops() {
  try {
    const data = localStorage.getItem('lastplate_favorite_shops');
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

export function setFavoriteShops(shops) {
  try {
    localStorage.setItem('lastplate_favorite_shops', JSON.stringify(shops));
  } catch {
    // Ignore storage quota errors
  }
}

export async function syncFavoriteShops() {
  try {
    const { shops } = await api('/api/alerts');
    if (Array.isArray(shops)) {
      setFavoriteShops(shops);
      return shops;
    }
  } catch {
    // Fall back to local cache when offline
  }
  return getFavoriteShops();
}

export async function saveFavoriteShopRemote(shopName, active) {
  try {
    if (active) {
      const { shops } = await api('/api/alerts', { shop: shopName }, 'POST');
      if (Array.isArray(shops)) setFavoriteShops(shops);
    } else {
      const { shops } = await api(`/api/alerts?shop=${encodeURIComponent(shopName)}`, undefined, 'DELETE');
      if (Array.isArray(shops)) setFavoriteShops(shops);
    }
    return { synced: true };
  } catch {
    // Offline fallback already persisted locally
    return { synced: false };
  }
}
