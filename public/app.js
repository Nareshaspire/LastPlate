import {
  api,
  escapeHTML,
  formatCountdown,
  formatDistanceText,
  formatMoney,
  getCountdownBadge,
  haversineKm,
  makeIdempotencyKey,
  resolvePostalCodeLocation
} from './js/utils.js';
import { fireConfetti, playCelebrationChime, playSuccessBeep } from './js/effects.js';
import { renderQRCodeSVG } from './js/qr.js';
import { ensureLeafletLoaded } from './js/lazy-assets.js';
import { stopCameraScanner } from './js/scanner.js';
import { createSellerConsole } from './js/seller-console.js';
import {
  getBuyerPickups,
  getFavoriteShops,
  saveBuyerPickup,
  saveFavoriteShopRemote,
  setFavoriteShops,
  syncBuyerPickups,
  syncFavoriteShops
} from './js/storage.js';

let pendingServiceWorker = null;
let swReloadRequested = false;

function showSwUpdatePrompt(worker) {
  pendingServiceWorker = worker;
  document.querySelector('#sw-update-banner')?.classList.remove('hidden');
}

if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloadRequested) window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((registration) => {
      if (registration.waiting && navigator.serviceWorker.controller) {
        showSwUpdatePrompt(registration.waiting);
      }
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showSwUpdatePrompt(installing);
          }
        });
      });
    }).catch((err) => {
      console.debug('ServiceWorker notice:', err);
    });
  });
}

const state = {
  listings: [],
  filter: 'All',
  dietary: 'all',
  view: 'grid',
  config: null,
  selected: null,
  quantity: 1,
  pendingCheckout: null,
  recommendations: [],
  userLocation: null,
  isOffline: !navigator.onLine,
  listingsFromCache: false
};

let paypalSdkPromise = null;
let listingsReqId = 0;
let aiReqId = 0;
let aiAbortController = null;
const followQueues = new Map();

const grid = document.querySelector('#listing-grid');
const overlay = document.querySelector('#overlay');
const drawerContent = document.querySelector('#drawer-content');
const toast = document.querySelector('#toast');
let toastTimer;

const money = (amount) => formatMoney(amount, state.config?.currency || 'USD');

const { openSeller } = createSellerConsole({
  drawerContent,
  openDrawer,
  notify,
  money,
  formatStatusLabel,
  getConfig: () => state.config,
  clearSelection: () => { state.selected = null; },
  refreshListings
});

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

async function shareListing(id) {
  const listing = state.listings.find((item) => String(item.id) === String(id));
  if (!listing) return;
  const shareData = {
    title: `${listing.title} — LastPlate`,
    text: `Just found ${listing.title} at ${listing.shop} for ${money(listing.price)} (save ${listing.discountPercent || 50}%) before closing on LastPlate!`,
    url: `${window.location.origin}#${listing.id}`
  };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else {
      await navigator.clipboard.writeText(`${shareData.text} ${shareData.url}`);
      notify('Link and find details copied to clipboard!');
    }
  } catch (err) {
    if (err.name !== 'AbortError') notify('Link copied to clipboard!');
  }
}

const toFiniteCoord = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

function getDistanceForListing(listing) {
  const lat = toFiniteCoord(listing?.lat);
  const lng = toFiniteCoord(listing?.lng);
  if (!state.userLocation || lat === null || lng === null) return null;
  return haversineKm(state.userLocation.lat, state.userLocation.lng, lat, lng);
}

function applyDistanceMetadata(items) {
  if (!state.userLocation) return items.map((listing) => ({ ...listing, distanceKm: null, distance: 'Distance unavailable' }));
  return items.map((listing) => {
    const distanceKm = getDistanceForListing(listing);
    return {
      ...listing,
      distanceKm,
      distance: distanceKm === null ? 'Distance unavailable' : formatDistanceText(distanceKm)
    };
  });
}

function sortByDistance(items) {
  if (!state.userLocation) return items;
  return [...items].sort((a, b) => {
    const distanceA = getDistanceForListing(a);
    const distanceB = getDistanceForListing(b);
    if (distanceA == null && distanceB == null) return 0;
    if (distanceA == null) return 1;
    if (distanceB == null) return -1;
    return distanceA - distanceB;
  });
}

function setUserLocation(location, { persist = true } = {}) {
  state.userLocation = location
    ? { lat: Number(location.lat), lng: Number(location.lng), label: location.label || 'My location', source: location.source || 'manual' }
    : null;
  if (persist) {
    try {
      if (state.userLocation) localStorage.setItem('lastplate_user_location', JSON.stringify(state.userLocation));
      else localStorage.removeItem('lastplate_user_location');
    } catch (error) {
      console.warn('Could not persist user location:', error);
    }
  }
  updateLocationPill();
}

function loadUserLocation() {
  try {
    const saved = localStorage.getItem('lastplate_user_location');
    if (!saved) return;
    const parsed = JSON.parse(saved);
    const lat = toFiniteCoord(parsed?.lat);
    const lng = toFiniteCoord(parsed?.lng);
    if (lat !== null && lng !== null) {
      state.userLocation = { ...parsed, lat, lng, source: parsed.source || 'saved' };
    }
  } catch (error) {
    console.warn('Could not restore user location:', error);
  }
  updateLocationPill();
}

function toggleLocationMenu(forceOpen) {
  const menu = document.querySelector('#location-menu');
  const pill = document.querySelector('#location-pill-button');
  if (!menu || !pill) return;
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !shouldOpen);
  pill.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
}

function updateLocationPill() {
  const label = document.querySelector('#location-pill-label');
  if (!label) return;
  label.textContent = state.userLocation ? (state.userLocation.label || 'My location') : 'Use my location';
}

function clearLocation() {
  setUserLocation(null);
  toggleLocationMenu(false);
  renderListings();
}

function requestUserLocation() {
  if (!('geolocation' in navigator)) {
    notify('This browser cannot access your location. Try a postal code instead.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      setUserLocation({ lat: coords.latitude, lng: coords.longitude, label: 'My current location', source: 'browser' });
      toggleLocationMenu(false);
      renderListings();
      notify('Using your current location to sort nearby finds.');
    },
    () => notify('Location access was denied. Try a postal code or select a city manually.'),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}

function applyPostalCodeLocation() {
  const input = document.querySelector('#postal-code-input');
  if (!input) return;
  const location = resolvePostalCodeLocation(input.value.trim());
  if (!location) {
    notify('Please enter a valid postal code like M5V 2T6.');
    return;
  }
  setUserLocation({ lat: location.lat, lng: location.lng, label: location.label, source: 'postal-code' });
  toggleLocationMenu(false);
  renderListings();
  notify(`Showing nearby results for ${location.label}.`);
}

let leafletMap = null;
let mapMarkers = [];

async function initOrUpdateMap(listings) {
  const mapEl = document.querySelector('#map-view');
  if (!mapEl) return;
  try {
    await ensureLeafletLoaded();
  } catch {
    mapEl.innerHTML = '<div class="map-fallback"><h3>Map view is unavailable right now</h3><p>The map library could not load. Switch back to Grid view to browse all finds and pickup addresses.</p><button type="button" class="button button-outline" id="map-fallback-grid-btn">Back to Grid</button></div>';
    mapEl.querySelector('#map-fallback-grid-btn')?.addEventListener('click', () => {
      document.querySelector('#view-grid-btn')?.click();
    });
    return;
  }
  if (typeof L === 'undefined') {
    mapEl.innerHTML = '<div class="map-fallback"><h3>Map view is unavailable right now</h3><p>The map library could not load. Switch back to Grid view to browse all finds and pickup addresses.</p><button type="button" class="button button-outline" id="map-fallback-grid-btn">Back to Grid</button></div>';
    mapEl.querySelector('#map-fallback-grid-btn')?.addEventListener('click', () => {
      document.querySelector('#view-grid-btn')?.click();
    });
    return;
  }
  if (!leafletMap) {
    leafletMap = L.map('map-view', { center: [43.6495, -79.3905], zoom: 14, zoomControl: true });
    const tileUrl = state.config?.mapTileUrl || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
    const tileAttribution = state.config?.mapTileAttribution || '© OpenStreetMap contributors';
    L.tileLayer(tileUrl, {
      maxZoom: 19,
      attribution: tileAttribution
    }).addTo(leafletMap);
    mapEl.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-open-listing]');
      if (btn) openListing(btn.dataset.openListing);
    });
  }
  mapMarkers.forEach((m) => leafletMap.removeLayer(m));
  mapMarkers = [];

  listings.forEach((listing) => {
    if (!listing.lat || !listing.lng) return;
    const pinHtml = '<div class="custom-map-pin"><img src="/images/logo-icon-96.webp" alt="pin" width="26" height="26" style="width:26px; height:26px; object-fit:contain; transform:rotate(45deg);"></div>';
    const customIcon = L.divIcon({ html: pinHtml, className: '', iconSize: [44, 44], iconAnchor: [22, 44], popupAnchor: [0, -42] });
    const popupHtml = `
      <div class="map-popup-card">
        ${listing.imageUrl ? `<img class="map-popup-img" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}" width="220" height="120" loading="lazy">` : ''}
        <div class="map-popup-shop">${escapeHTML(listing.shop)}</div>
        <div class="map-popup-title">${escapeHTML(listing.title)}</div>
        <div class="map-popup-price">${money(listing.price)} <small style="color:#788474;font-size:11px;font-weight:500;">· 📍 ${escapeHTML(listing.distance || 'Downtown')}</small></div>
        <button type="button" class="map-popup-btn" data-open-listing="${escapeHTML(listing.id)}">View bundle ↗</button>
      </div>`;
    mapMarkers.push(L.marker([listing.lat, listing.lng], { icon: customIcon }).addTo(leafletMap).bindPopup(popupHtml));
  });

  if (mapMarkers.length > 0) {
    leafletMap.fitBounds(L.featureGroup(mapMarkers).getBounds().pad(0.18));
  }
  setTimeout(() => { if (leafletMap) leafletMap.invalidateSize(); }, 250);
}

function updatePickupsBadge() {
  const badge = document.querySelector('#my-pickups-badge');
  if (!badge) return;
  const list = getBuyerPickups();
  badge.textContent = list.length;
  badge.classList.toggle('hidden', list.length === 0);
}

function updateFavoritesBadge() {
  const badge = document.querySelector('#count-favorites');
  if (badge) badge.textContent = getFavoriteShops().length;
}

async function toggleFavoriteShop(shopName, btnEl) {
  const favs = getFavoriteShops();
  const idx = favs.indexOf(shopName);
  let active = false;
  if (idx >= 0) {
    favs.splice(idx, 1);
  } else {
    favs.push(shopName);
    active = true;
  }
  setFavoriteShops(favs);
  updateFavoritesBadge();

  if (btnEl) {
    btnEl.classList.toggle('active', active);
    btnEl.setAttribute('aria-pressed', String(active));
    if (btnEl.classList.contains('save-tag')) {
      btnEl.textContent = active ? '♥' : '♡';
    } else if (btnEl.id === 'drawer-toggle-alert') {
      btnEl.innerHTML = active ? '♥ Following shop' : '♡ Follow shop (in-app alerts)';
    }
  }

  if (state.filter === 'Favorites') renderListings();
  const prev = followQueues.get(shopName) || Promise.resolve();
  const nextOp = prev.catch(() => {}).then(async () => {
    const { synced } = await saveFavoriteShopRemote(shopName, active);
    if (active) {
      notify(synced
        ? `Following ${shopName} — you will see in-app alerts when surplus is posted.`
        : `Saved ${shopName} on this device. Will sync when you are back online.`);
    } else {
      notify(synced
        ? `Unfollowed ${shopName}.`
        : `Removed ${shopName} on this device. Will sync when back online.`);
    }
  });
  followQueues.set(shopName, nextOp);
  await nextOp;
}

function checkActiveDropAlerts() {
  const favs = getFavoriteShops();
  if (!favs.length || !state.listings.length) return;
  const activeMatching = state.listings.filter((l) => favs.includes(l.shop) && Number(l.quantity) > 0);
  if (!activeMatching.length) return;
  const uniqueShops = [...new Set(activeMatching.map((l) => l.shop))];
  const dropToastKey = `lastplate_drop_alert_seen_${new Date().toDateString()}`;
  if (!sessionStorage.getItem(dropToastKey)) {
    sessionStorage.setItem(dropToastKey, 'true');
    setTimeout(() => notify(`🔔 Drop Alert: ${uniqueShops.join(', ')} has fresh surplus available right now!`), 1500);
  }
}

const ORDER_STATUS_LABELS = {
  created: '◷ Pending checkout',
  capturing: '◷ Confirming payment',
  reserved: '◷ Reserved',
  paid: '✓ Paid',
  ready: '● Ready for pickup',
  picked_up: '✓ Picked up',
  refund_pending: '↺ Refund in progress',
  manual_review: '⚠ Under review',
  cancelled: '✕ Cancelled',
  expired: '⏱ Expired'
};

function formatStatusLabel(status) {
  return Object.hasOwn(ORDER_STATUS_LABELS, status) ? ORDER_STATUS_LABELS[status] : String(status || 'reserved');
}

function resetDiscoveryFilters() {
  state.filter = 'All';
  state.dietary = 'all';
  state.recommendations = [];
  document.querySelectorAll('.filter').forEach((item) => {
    const isAll = item.dataset.filter === 'All';
    item.classList.toggle('active', isAll);
    item.setAttribute('aria-pressed', String(isAll));
  });
  document.querySelectorAll('.dietary-pill').forEach((pill) => pill.classList.toggle('active', pill.dataset.dietary === 'all'));
  document.querySelector('#ai-results')?.classList.add('hidden');
  renderListings();
}

function updateZeroState(visibleCount, favs) {
  const emptyEl = document.querySelector('#empty-state');
  const iconEl = document.querySelector('#empty-state-icon');
  const titleEl = document.querySelector('#empty-state-title');
  const copyEl = document.querySelector('#empty-state-copy');
  const actionEl = document.querySelector('#empty-state-action');
  if (!emptyEl) return;

  emptyEl.classList.toggle('hidden', visibleCount > 0);
  if (visibleCount > 0) return;

  if (state.filter === 'Favorites' && favs.length === 0) {
    iconEl.textContent = '🔔';
    titleEl.textContent = 'No drop alerts saved yet';
    copyEl.textContent = 'Tap the heart on any bakery or café card to keep track of their closing-time drops here.';
    actionEl.innerHTML = '<button type="button" class="button button-dark empty-state-btn" data-reset-filters>Browse all finds</button>';
  } else if (state.filter !== 'All' || state.dietary !== 'all' || state.recommendations.length > 0) {
    iconEl.textContent = '🔎';
    titleEl.textContent = 'No matches for your current filters';
    const parts = [];
    if (state.filter !== 'All') parts.push(state.filter);
    if (state.dietary !== 'all') parts.push(state.dietary);
    if (state.recommendations.length > 0) parts.push('search match');
    copyEl.textContent = `Nothing available right now for ${parts.join(' · ')}. Try broadening your view.`;
    actionEl.innerHTML = '<button type="button" class="button button-dark empty-state-btn" data-reset-filters>Clear filters</button>';
  } else {
    iconEl.textContent = '🍃';
    titleEl.textContent = 'Nothing on the menu just yet';
    copyEl.textContent = 'Local shops typically post closing surplus in the late afternoon. Check back soon.';
    actionEl.innerHTML = '';
  }
}

function updateResultsStatus(visibleCount) {
  const bar = document.querySelector('#results-status');
  const textEl = document.querySelector('#results-status-text');
  if (!bar || !textEl) return;

  const hasFilters = state.filter !== 'All' || state.dietary !== 'all' || state.recommendations.length > 0;
  if (!hasFilters && !state.userLocation) {
    bar.classList.add('hidden');
    return;
  }

  const parts = [`Showing ${visibleCount} find${visibleCount === 1 ? '' : 's'}`];
  if (state.filter !== 'All') parts.push(state.filter === 'Favorites' ? 'from your alerts' : `in ${state.filter}`);
  if (state.dietary !== 'all') parts.push(state.dietary);
  if (state.recommendations.length > 0) parts.push('matching your search');
  if (state.userLocation) parts.push(`sorted near ${state.userLocation.label}`);

  textEl.textContent = parts.join(' · ');
  bar.classList.remove('hidden');
}

function renderListings() {
  const favs = getFavoriteShops();
  updateFavoritesBadge();
  const filtered = state.listings.filter((listing) => {
    let catMatch = true;
    if (state.filter === 'Favorites') catMatch = favs.includes(listing.shop);
    else if (state.filter !== 'All') catMatch = listing.category.toLowerCase() === state.filter.toLowerCase();
    const dietMatch = state.dietary === 'all' || (Array.isArray(listing.dietary) && listing.dietary.includes(state.dietary));
    return catMatch && dietMatch;
  });
  const matches = new Map(state.recommendations.map((item) => [String(item.listingId), item.reason]));
  let visible = state.recommendations.length
    ? state.recommendations.map((item) => state.listings.find((listing) => String(listing.id) === String(item.listingId))).filter(Boolean)
    : filtered;
  visible = state.userLocation ? sortByDistance(applyDistanceMetadata(visible)) : applyDistanceMetadata(visible);

  document.querySelector('#count-all').textContent = state.listings.length;
  updateZeroState(visible.length, favs);
  updateResultsStatus(visible.length);

  const mapEl = document.querySelector('#map-view');
  if (state.view === 'map') {
    grid.classList.add('hidden');
    if (mapEl) {
      mapEl.classList.remove('hidden');
      initOrUpdateMap(visible);
    }
    return;
  }
  grid.classList.remove('hidden');
  if (mapEl) mapEl.classList.add('hidden');

  grid.innerHTML = visible.map((listing) => {
    const categoryClass = listing.category.toLowerCase() === 'bakery' ? 'bakery' : listing.category.toLowerCase() === 'cafe' ? 'cafe' : 'other';
    const isUrgent = Number(listing.quantity) <= 2;
    const discount = listing.discountPercent || 0;
    const countdown = getCountdownBadge(listing.pickupBy);
    const metaRight = isUrgent ? `⚡ Only ${listing.quantity} left` : `${listing.quantity} left`;
    const distanceHint = state.userLocation && listing.distance && listing.distance !== 'Distance unavailable'
      ? ` · ${escapeHTML(listing.distance)}`
      : '';
    return `<article class="listing-card" data-id="${escapeHTML(listing.id)}">
      <div class="card-art ${categoryClass}">
        ${listing.imageUrl ? `<img class="card-photo" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}" width="360" height="220" loading="lazy" />` : ''}
        <div class="card-photo-overlay"></div>
        <div class="card-top-tags">
          ${discount > 0 ? `<span class="discount-pill">Save ${discount}%</span>` : `<span class="category-tag">${escapeHTML(listing.category)}</span>`}
          ${state.listingsFromCache ? '<span class="offline-pill">Cached</span>' : ''}
        </div>
        <span class="card-emoji card-emoji-fallback" aria-hidden="true">${escapeHTML(listing.image || '🥖')}</span>
        <button class="save-tag ${favs.includes(listing.shop) ? 'active' : ''}" type="button" aria-label="Follow ${escapeHTML(listing.shop)}" aria-pressed="${favs.includes(listing.shop)}" title="Follow ${escapeHTML(listing.shop)} for in-app alerts" data-favorite-shop="${escapeHTML(listing.shop)}">${favs.includes(listing.shop) ? '♥' : '♡'}</button>
      </div>
      <div class="card-body">
        <div class="card-shop-row">
          <span class="card-shop">${escapeHTML(listing.shop)}${distanceHint}</span>
          ${listing.positivePercent !== null && listing.ratingCount >= 3 ? `<span class="card-rating" title="Verified post-pickup ratings">👍 ${listing.positivePercent}% (${listing.ratingCount})</span>` : ''}
        </div>
        <div class="card-title-row">
          <h3 class="card-title"><button type="button" class="card-title-btn" data-open-listing="${escapeHTML(listing.id)}">${escapeHTML(listing.title)}</button></h3>
          <div class="price"><strong>${money(listing.price)}</strong>${listing.originalValue ? `<del>${money(listing.originalValue)}</del>` : ''}</div>
        </div>
        ${matches.has(String(listing.id)) ? `<div class="ai-match-reason"><span>✳</span> ${escapeHTML(matches.get(String(listing.id)))}</div>` : ''}
        <div class="card-meta">
          <span class="pickup-time">${countdown}</span>
          <span class="stock ${isUrgent ? 'urgency-stock' : ''}">${metaRight}</span>
        </div>
      </div>
    </article>`;
  }).join('');
}

grid.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement && event.target.classList.contains('card-photo')) {
    event.target.classList.add('hidden');
  }
}, true);

grid.addEventListener('click', (event) => {
  const shareBtn = event.target.closest('[data-share-id]');
  if (shareBtn) {
    event.stopPropagation();
    shareListing(shareBtn.dataset.shareId);
    return;
  }
  const favBtn = event.target.closest('[data-favorite-shop]');
  if (favBtn) {
    event.stopPropagation();
    toggleFavoriteShop(favBtn.dataset.favoriteShop, favBtn);
    return;
  }
  const card = event.target.closest('.listing-card');
  if (card) openListing(card.dataset.id);
});

grid.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (event.target.closest('button, a, input, select, textarea')) return;
  const card = event.target.closest('.listing-card');
  if (card) {
    event.preventDefault();
    openListing(card.dataset.id);
  }
});

let lastDrawerTrigger = null;

function openDrawer() {
  lastDrawerTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  document.querySelector('#close-drawer')?.focus();
}

function closeDrawer() {
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  state.selected = null;
  lastDrawerTrigger?.focus?.();
  lastDrawerTrigger = null;
}

function openListing(id) {
  const listing = state.listings.find((item) => String(item.id) === String(id));
  if (!listing) return;
  state.selected = listing;
  state.quantity = 1;
  state.pendingCheckout = null;
  const tags = (listing.tags || []).map((tag) => `<span>${escapeHTML(tag)}</span>`).join('');
  const isDemo = !state.config?.paypalConfigured;
  const isUrgent = Number(listing.quantity) <= 2;
  const discount = listing.discountPercent || 0;
  const isFav = getFavoriteShops().includes(listing.shop);
  const checkout = isDemo
    ? '<div class="checkout-wrap"><button class="demo-checkout" id="demo-checkout">Reserve for pickup</button><p class="demo-note"><span class="demo-badge">Demo only</span> No payment is taken in this demo flow.</p></div>'
    : '<div class="checkout-wrap"><div id="paypal-buttons" class="paypal-area"></div><p class="demo-note">PayPal sandbox · no real money</p></div>';

  drawerContent.innerHTML = `
    <div class="drawer-art">
      ${listing.imageUrl ? `<img class="drawer-photo" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}" width="480" height="260" loading="lazy" />` : ''}
      <div class="drawer-emoji-fallback" style="${listing.imageUrl ? 'display:none;' : ''}"><span>${escapeHTML(listing.image || '🥖')}</span></div>
      ${discount > 0 ? `<span class="drawer-discount-tag">Save ${discount}%</span>` : ''}
    </div>
    <div class="drawer-header-meta">
      <span class="drawer-shop-badge">🏪 <b>${escapeHTML(listing.shop)}</b></span>
      ${listing.positivePercent !== null && listing.ratingCount >= 3 ? `<span class="drawer-rating-badge">👍 ${listing.positivePercent}% (${listing.ratingCount} verified)</span>` : ''}
    </div>
    <h2 class="drawer-title" id="drawer-title">${escapeHTML(listing.title)}</h2>
    <p class="drawer-desc">${escapeHTML(listing.description)}</p>
    <div class="detail-box">
      <div class="detail-line"><span>Pick up by</span><b>${escapeHTML(listing.pickupBy)}</b></div>
      <div class="detail-line"><span>Address</span><b>${escapeHTML(listing.address || 'See shop for location')}</b></div>
      <div class="detail-line"><span>Availability</span><b class="${isUrgent ? 'urgency-stock' : ''}">${isUrgent ? `⚡ Only ${listing.quantity} left` : `${listing.quantity} left`}</b></div>
    </div>
    <div class="allergen-note"><b>Ingredients & allergens from the shop</b><br>${escapeHTML(listing.ingredients || 'Ask the shop directly about ingredients and allergens.')}<br><small>Dietary: ${Array.isArray(listing.dietary) && listing.dietary.length ? escapeHTML(listing.dietary.join(', ')) : 'Not specified — ask the shop directly'}</small></div>
    <div class="drawer-tags">${tags}</div>
    <div class="buy-row">
      <div class="buy-price" id="buy-price">
        ${money(listing.price)} <small>/ bundle</small>
        ${listing.originalValue ? `<del class="buy-original">${money(listing.originalValue)}</del>` : ''}
      </div>
      <div class="quantity">
        <button id="quantity-minus" aria-label="Remove one">−</button>
        <span id="quantity-count">1</span>
        <button id="quantity-plus" aria-label="Add one">+</button>
      </div>
    </div>
    ${checkout}
    <div class="drawer-secondary-actions">
      <button type="button" class="drawer-secondary-btn ${isFav ? 'active' : ''}" id="drawer-toggle-alert" aria-pressed="${isFav}">
        ${isFav ? '♥ Following shop' : '♡ Follow shop (in-app alerts)'}
      </button>
      <button type="button" class="drawer-secondary-btn" id="drawer-share-find">↗ Share find</button>
    </div>
    <div class="drawer-impact-box" style="margin-top:14px;">
      <span class="impact-icon">🌱</span>
      <div class="impact-text">
        <strong>Estimated impact: ~${Number(listing.estimatedCo2Kg ?? state.config?.co2KgPerMeal ?? 2.45).toFixed(2)} kg CO₂ per bundle*</strong>
        <span>*Standardized estimate per rescued meal bundle.</span>
      </div>
    </div>`;
  openDrawer();
  drawerContent.querySelector('.drawer-photo')?.addEventListener('error', (e) => {
    e.currentTarget.style.display = 'none';
    if (e.currentTarget.nextElementSibling) e.currentTarget.nextElementSibling.style.display = 'flex';
  });
  document.querySelector('#drawer-toggle-alert')?.addEventListener('click', (e) => toggleFavoriteShop(listing.shop, e.currentTarget));
  document.querySelector('#drawer-share-find')?.addEventListener('click', () => shareListing(listing.id));

  const updateQuantity = (next) => {
    const clamped = Math.max(1, Math.min(listing.quantity, next));
    if (clamped !== state.quantity) state.pendingCheckout = null;
    state.quantity = clamped;
    document.querySelector('#quantity-count').textContent = state.quantity;
    document.querySelector('#buy-price').innerHTML = `
      ${money(listing.price * state.quantity)} <small>/ ${state.quantity} bundle${state.quantity === 1 ? '' : 's'}</small>
      ${listing.originalValue ? `<del class="buy-original">${money(listing.originalValue * state.quantity)}</del>` : ''}`;
  };
  document.querySelector('#quantity-minus').addEventListener('click', () => updateQuantity(state.quantity - 1));
  document.querySelector('#quantity-plus').addEventListener('click', () => updateQuantity(state.quantity + 1));
  if (isDemo) document.querySelector('#demo-checkout').addEventListener('click', () => demoPurchase(listing));
  else mountPaypal(listing);
}

async function demoPurchase(listing) {
  const button = document.querySelector('#demo-checkout');
  if (!button || button.disabled) return;
  const listingSnapshot = { ...listing };
  const qtySnapshot = state.quantity;
  button.disabled = true;
  button.textContent = 'Saving your pickup…';
  try {
    let pending = state.pendingCheckout;
    if (!pending || pending.listingId !== listingSnapshot.id || pending.quantity !== qtySnapshot) {
      const createKey = makeIdempotencyKey('order-create');
      const order = await api('/api/orders/create', { listingId: listingSnapshot.id, quantity: qtySnapshot }, 'POST', { 'Idempotency-Key': createKey });
      pending = { listingId: listingSnapshot.id, quantity: qtySnapshot, createKey, order };
      state.pendingCheckout = pending;
    }
    const result = await api('/api/orders/capture', { orderId: pending.order.id, checkoutToken: pending.order.checkoutToken }, 'POST', { 'Idempotency-Key': `${pending.createKey}:capture` });
    state.pendingCheckout = null;
    showSuccess(result, true, listingSnapshot, qtySnapshot);
  } catch (error) {
    notify(error.message);
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = state.pendingCheckout ? 'Retry pickup confirmation' : 'Reserve for pickup';
    }
  }
}

async function showSuccess(result, demo, listingSnapshot = state.selected, qtySnapshot = state.quantity) {
  playCelebrationChime();
  fireConfetti();
  const pickupCode = result.pickupCode || 'SAVED';
  const title = result.listing || listingSnapshot?.title || 'Surplus bundle';
  const shop = listingSnapshot?.shop || 'Local shop';
  const address = listingSnapshot?.address || 'See shop for location';
  const pickupBy = listingSnapshot?.pickupBy || 'Today before closing';
  const qty = qtySnapshot || 1;
  const qrSVG = renderQRCodeSVG(pickupCode, 130);

  saveBuyerPickup({
    id: result.order?.id || Date.now(),
    pickupCode,
    title,
    shop,
    address,
    pickupBy,
    quantity: qty,
    price: (listingSnapshot?.price || 0) * qty,
    status: result.order?.status || 'reserved',
    demo: Boolean(demo),
    createdAt: new Date().toISOString()
  });
  updatePickupsBadge();

  // Do not clobber the drawer if the user navigated to a different listing/view while checkout was in flight.
  if (listingSnapshot?.id && state.selected?.id !== listingSnapshot.id) {
    notify(`Pickup pass ${pickupCode} saved to My Pickups.`);
    return;
  }

  drawerContent.innerHTML = `
    <div class="pickup-success">
      <div class="success-icon">✓</div>
      <span class="demo-badge">${demo ? 'Demo reservation' : 'Sandbox payment complete'}</span>
      <h2>You saved a little something.</h2>
      <p>${demo ? 'Your demo pickup has been reserved.' : 'Your PayPal sandbox payment is complete.'} Show this pass or pickup code at the shop before closing to collect your <b>${escapeHTML(title)}</b>.</p>
      <div class="pickup-pass-card">
        <div class="pass-qr">${qrSVG}</div>
        <div class="pickup-code">YOUR PICKUP CODE<strong>${escapeHTML(pickupCode)}</strong></div>
        <div class="pass-details">
          <div><span>Shop</span><b>${escapeHTML(shop)}</b></div>
          <div><span>Pick up by</span><b>${escapeHTML(pickupBy)}</b></div>
          <div><span>Quantity</span><b>${qty} bundle${qty === 1 ? '' : 's'}</b></div>
        </div>
      </div>
      <div class="next-steps-strip">
        <strong>What happens next</strong>
        <ol>
          <li>Head to <b>${escapeHTML(address)}</b> before <b>${escapeHTML(pickupBy)}</b>.</li>
          <li>Show this QR pass or code <b>${escapeHTML(pickupCode)}</b> at pickup.</li>
          <li>Reopen it anytime under <b>My Pickups</b> in the top bar.</li>
        </ol>
      </div>
      <div class="pass-actions">
        <button class="button button-dark" id="view-pickups-btn" style="width:100%;justify-content:center">Open My Pickup Passes <span>↗</span></button>
        <button class="button button-outline" id="done-button" style="width:100%;justify-content:center;margin-top:8px">Back to today’s menu</button>
      </div>
    </div>`;

  document.querySelector('#done-button')?.addEventListener('click', async () => { closeDrawer(); await refreshListings(); });
  document.querySelector('#view-pickups-btn')?.addEventListener('click', () => renderMyPickups());
}

function loadPaypalSdk() {
  if (window.paypal) return Promise.resolve(window.paypal);
  if (paypalSdkPromise) return paypalSdkPromise;
  paypalSdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(state.config.paypalClientId)}&currency=${encodeURIComponent(state.config.currency)}&intent=capture`;
    script.onload = () => resolve(window.paypal);
    script.onerror = () => {
      script.remove();
      paypalSdkPromise = null;
      reject(new Error('Could not load PayPal sandbox checkout.'));
    };
    document.head.append(script);
  });
  return paypalSdkPromise;
}

async function mountPaypal(listing) {
  const listingSnapshot = { ...listing };
  try {
    const paypal = await loadPaypalSdk();
    if (!paypal || state.selected?.id !== listingSnapshot.id || !document.querySelector('#paypal-buttons')) return;
    let activeCheckoutToken = null;
    let activeCreateKey = null;
    let qtySnapshot = state.quantity;
    paypal.Buttons({
      style: { layout: 'vertical', shape: 'rect', label: 'paypal', height: 42 },
      createOrder: async () => {
        qtySnapshot = state.quantity;
        activeCreateKey = makeIdempotencyKey('pp-create');
        const created = await api('/api/orders/create', { listingId: listingSnapshot.id, quantity: qtySnapshot }, 'POST', { 'Idempotency-Key': activeCreateKey });
        activeCheckoutToken = created.checkoutToken;
        return created.id;
      },
      onApprove: async (data) => {
        try {
          const result = await api('/api/orders/capture', { orderId: data.orderID, checkoutToken: activeCheckoutToken }, 'POST', { 'Idempotency-Key': `${activeCreateKey || makeIdempotencyKey('pp')}:capture` });
          showSuccess(result, false, listingSnapshot, qtySnapshot);
        } catch (error) {
          notify(error.message);
        }
      },
      onError: (error) => notify(error.message || 'PayPal checkout could not complete.')
    }).render('#paypal-buttons');
  } catch (error) {
    notify(error.message || 'Could not load PayPal sandbox checkout.');
  }
}

async function renderMyPickups() {
  state.selected = null;
  const pickups = await syncBuyerPickups();
  updatePickupsBadge();
  drawerContent.innerHTML = `
    <div class="my-pickups-head">
      <div class="eyebrow"><span class="eyebrow-dot"></span> YOUR ORDERS</div>
      <h2 id="drawer-title">My Pickup Passes</h2>
      <p>Show these tickets to store clerks when picking up your food before closing time.</p>
    </div>
    ${pickups.length ? `
      <div class="user-impact-card">
        <div class="user-impact-title">🌱 Your Food Rescue Impact</div>
        <div class="user-impact-stats">
          <div><strong>${pickups.reduce((acc, t) => acc + (Number.isFinite(Number(t.quantity)) ? Number(t.quantity) : 0), 0)}</strong><span>Meals saved</span></div>
          <div><strong>$${(pickups.reduce((acc, t) => acc + (Number.isFinite(Number(t.quantity)) ? Number(t.quantity) : 0), 0) * 14.5).toFixed(0)}</strong><span>Est. saved*</span></div>
          <div><strong>${(pickups.reduce((acc, t) => acc + (Number.isFinite(Number(t.quantity)) ? Number(t.quantity) : 0), 0) * Number(state.config?.co2KgPerMeal ?? 2.45)).toFixed(1)} kg</strong><span>CO₂ diverted*</span></div>
        </div>
        <p class="demo-note">*Estimated from average bundle savings and ${Number(state.config?.co2KgPerMeal ?? 2.45).toFixed(2)} kg CO₂ per meal.</p>
        <button type="button" class="user-impact-share-btn" id="share-my-impact-btn">Share My Eco-Impact ↗</button>
      </div>` : ''}
    <div class="my-pickups-list">
      ${pickups.length ? pickups.map((ticket) => `
        <article class="pickup-ticket-item">
          <div class="ticket-top">
            <div>
              <span class="ticket-shop">${escapeHTML(ticket.shop)}</span>
              <h4 class="ticket-title">${escapeHTML(ticket.title)}</h4>
            </div>
            <span class="status-pill" data-status="${escapeHTML(ticket.status || 'reserved')}">${escapeHTML(formatStatusLabel(ticket.status || (ticket.demo ? 'reserved' : 'paid')))}</span>
          </div>
          <div class="ticket-qr-row">
            <div class="ticket-qr-wrap">${renderQRCodeSVG(ticket.pickupCode, 110)}</div>
            <div class="ticket-info-wrap">
              <div class="ticket-code-label">PICKUP CODE</div>
              <div class="ticket-code-text">${escapeHTML(ticket.pickupCode)}</div>
              <div class="ticket-meta-line"><span>Pick up by</span> <b>${escapeHTML(ticket.pickupBy)}</b></div>
              <div class="ticket-meta-line"><span>Location</span> <b>${escapeHTML(ticket.address)}</b></div>
              <div class="ticket-meta-line"><span>Qty</span> <b>${ticket.quantity} bundle${ticket.quantity === 1 ? '' : 's'} (${money(ticket.price)})</b></div>
            </div>
          </div>
          ${ticket.status === 'picked_up' ? `
            <div class="ticket-rating-row">
              ${ticket.rating === 1 || ticket.rating === -1
                ? `<span class="ticket-rated-note">Thanks — you rated this pickup ${ticket.rating === 1 ? '👍' : '👎'}</span>`
                : `<span>How was your pickup?</span>
                   <div class="ticket-rating-btns">
                     <button type="button" class="rate-pickup-btn" data-rate-order="${escapeHTML(ticket.id)}" data-rate-value="1" aria-label="Thumbs up pickup">👍</button>
                     <button type="button" class="rate-pickup-btn" data-rate-order="${escapeHTML(ticket.id)}" data-rate-value="-1" aria-label="Thumbs down pickup">👎</button>
                   </div>`}
            </div>` : ''}
        </article>`).join('') : `
        <div class="empty-state" style="padding:40px 10px;">
          <div>🎟️</div>
          <h3>No active passes</h3>
          <p>When you reserve or buy a surplus bundle, your ticket and QR code will be saved right here.</p>
        </div>`}
    </div>`;
  openDrawer();
  document.querySelector('#share-my-impact-btn')?.addEventListener('click', async () => {
    const totalMeals = pickups.reduce((acc, t) => acc + (Number.isFinite(Number(t.quantity)) ? Number(t.quantity) : 0), 0);
    const co2Factor = Number(state.config?.co2KgPerMeal ?? 2.45);
    const text = `I've rescued ${totalMeals} meals and kept ${(totalMeals * co2Factor).toFixed(1)} kg of CO₂ out of landfills using LastPlate! 🌱`;
    try {
      if (navigator.share) await navigator.share({ title: 'My LastPlate Impact', text, url: window.location.origin });
      else {
        await navigator.clipboard.writeText(`${text} ${window.location.origin}`);
        notify('Your eco-impact badge copied to clipboard!');
      }
    } catch (e) {
      if (e.name !== 'AbortError') notify('Impact badge copied to clipboard!');
    }
  });
}

async function refreshListings() {
  const reqId = ++listingsReqId;
  const items = await api('/api/listings');
  if (reqId !== listingsReqId) return;
  state.listings = items;
  renderListings();
}

function updateOfflineStatus() {
  const banner = document.querySelector('#offline-banner');
  const text = document.querySelector('#offline-banner-text');
  if (!banner || !text) return;

  const show = state.isOffline || state.listingsFromCache;
  banner.classList.toggle('hidden', !show);
  if (state.listingsFromCache) {
    text.textContent = 'Showing cached listings. You appear to be offline — live stock may have changed.';
  } else if (state.isOffline) {
    text.textContent = 'No internet connection. Saved passes remain accessible; checkout requires a connection.';
  }
}

function renderAboutUs() {
  state.selected = null;
  drawerContent.innerHTML = `
    <div class="about-drawer-head">
      <img src="/images/logo.webp" alt="LastPlate" width="103" height="84" style="max-height: 84px; width: auto; display: block; margin: 0 0 16px;">
      <div class="eyebrow"><span class="eyebrow-dot"></span> OUR STORY & MISSION</div>
      <h2 id="drawer-title">Good food deserves another day.</h2>
      <p class="about-tagline">LastPlate is a neighborhood food rescue platform connecting hungry locals with beloved bakeries and cafés before closing time.</p>
    </div>
    <div class="about-hero-card">
      <div class="about-stat-row">
        <div class="about-stat"><strong>1,480+</strong><span>Meals rescued*</span></div>
        <div class="about-stat"><strong>3.2 t</strong><span>CO₂ prevented*</span></div>
        <div class="about-stat"><strong>$18k+</strong><span>Saved by locals*</span></div>
      </div>
      <p style="margin:8px 0 0;font-size:11.5px;color:var(--muted);text-align:center;">*Illustrative demo metrics. Live per-organization totals appear in the Merchant Console.</p>
    </div>
    <div class="about-section">
      <h3>Why we started LastPlate</h3>
      <p>Every single evening across Toronto, bakers and café cooks pull delicious sourdough loaves, butter croissants, sandwiches, and salads off the shelves simply because tomorrow needs a fresh kind of attention.</p>
      <p>Meanwhile, food costs keep rising. We built LastPlate to make rescue as easy as picking up an afternoon snack: shops list their extra bundles in 2 minutes, and neighbors collect them at a fair price instead of letting good food go to waste.</p>
    </div>
    <div class="about-values">
      <div class="about-value-item"><span class="value-icon">🥐</span><div><h4>Made fresh today</h4><p>Every bundle was prepared that morning or afternoon by the local shop you already know.</p></div></div>
      <div class="about-value-item"><span class="value-icon">🌱</span><div><h4>Real climate impact</h4><p>Food waste accounts for 8% of global greenhouse emissions. Every plate rescued keeps organic matter out of landfills.</p></div></div>
      <div class="about-value-item"><span class="value-icon">🤝</span><div><h4>100% locally owned</h4><p>We support independent neighborhood bakeries, family-run delis, and sustainable cafés.</p></div></div>
    </div>
    <div class="about-contact-card">
      <h4>Have a favorite bakery or question?</h4>
      <p>We’d love to hear from you or help your favorite neighborhood spot join LastPlate.</p>
      <a href="mailto:hello@lastplate.local" class="button button-dark" style="width:100%; justify-content:center; margin-top:10px;">Say hello <span>✉</span></a>
    </div>`;
  openDrawer();
}

document.querySelectorAll('.filter').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('.filter').forEach((item) => {
    const isActive = item === button;
    item.classList.toggle('active', isActive);
    item.setAttribute('aria-pressed', String(isActive));
  });
  state.filter = button.dataset.filter;
  state.recommendations = [];
  document.querySelector('#ai-results').classList.add('hidden');
  renderListings();
}));

document.querySelector('#ai-search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = document.querySelector('#ai-query').value.trim();
  if (!query) return;
  aiAbortController?.abort();
  const controller = new AbortController();
  aiAbortController = controller;
  const reqId = ++aiReqId;
  const button = document.querySelector('#ai-search-button');
  const results = document.querySelector('#ai-results');
  button.disabled = true;
  button.textContent = 'Finding a good fit…';
  results.classList.add('hidden');
  state.recommendations = [];
  renderListings();
  try {
    const data = await api('/api/ai/recommend', { query }, 'POST', {}, { signal: controller.signal });
    if (reqId !== aiReqId) return;
    state.recommendations = data.recommendations || [];
    results.className = 'ai-results';
    results.innerHTML = `<p>${escapeHTML(data.message)}${state.recommendations.length ? ` <b>${state.recommendations.length} match${state.recommendations.length === 1 ? '' : 'es'} below.</b>` : ''}</p><button type="button" id="clear-ai-results">Clear</button>`;
    document.querySelector('#clear-ai-results')?.addEventListener('click', () => {
      aiReqId += 1;
      aiAbortController?.abort();
      state.recommendations = [];
      results.classList.add('hidden');
      renderListings();
    });
    renderListings();
    results.classList.remove('hidden');
  } catch (error) {
    if (error?.name === 'AbortError' || reqId !== aiReqId) return;
    results.className = 'ai-results error';
    results.innerHTML = `<p>${escapeHTML(error.message)}</p><button type="button" id="dismiss-ai-error">Dismiss</button>`;
    document.querySelector('#dismiss-ai-error')?.addEventListener('click', () => results.classList.add('hidden'));
    results.classList.remove('hidden');
  } finally {
    if (reqId === aiReqId) {
      button.disabled = false;
      button.innerHTML = 'Find my match <span>↗</span>';
    }
  }
});

document.querySelectorAll('.prompt-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const input = document.querySelector('#ai-query');
    if (input && chip.dataset.query) {
      input.value = chip.dataset.query;
      document.querySelector('#ai-search-form')?.requestSubmit();
    }
  });
});

document.querySelector('#open-seller').addEventListener('click', () => openSeller('overview'));
document.querySelector('#open-seller-lower').addEventListener('click', () => openSeller('overview'));
document.querySelector('#open-my-pickups')?.addEventListener('click', renderMyPickups);
document.querySelector('#open-about')?.addEventListener('click', (e) => {
  e.preventDefault();
  history.pushState(null, '', '#about');
  renderAboutUs();
});
document.querySelector('#close-drawer').addEventListener('click', closeDrawer);
drawerContent.addEventListener('click', async (event) => {
  const rateBtn = event.target.closest('[data-rate-order]');
  if (!rateBtn) return;
  const orderId = rateBtn.dataset.rateOrder;
  const rating = Number(rateBtn.dataset.rateValue);
  rateBtn.disabled = true;
  try {
    await api(`/api/orders/${orderId}/rating`, { rating }, 'POST');
    notify(rating === 1 ? 'Thanks for the thumbs up!' : 'Thanks for your feedback.');
    await Promise.all([syncBuyerPickups(), refreshListings()]);
    await renderMyPickups();
  } catch (error) {
    notify(error.message);
    rateBtn.disabled = false;
  }
});
overlay.addEventListener('click', (event) => { if (event.target === overlay) closeDrawer(); });
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const cameraModal = document.querySelector('#camera-modal');
  if (cameraModal && !cameraModal.classList.contains('hidden')) {
    stopCameraScanner();
    return;
  }
  const locationMenu = document.querySelector('#location-menu');
  if (locationMenu && !locationMenu.classList.contains('hidden')) {
    toggleLocationMenu(false);
    return;
  }
  if (overlay.classList.contains('open')) closeDrawer();
});

document.addEventListener('click', (event) => {
  const locationPicker = document.querySelector('#location-picker');
  if (locationPicker && !locationPicker.contains(event.target)) toggleLocationMenu(false);
});
document.querySelector('#location-pill-button')?.addEventListener('click', () => {
  const menu = document.querySelector('#location-menu');
  if (!menu) return;
  menu.classList.toggle('hidden');
  document.querySelector('#location-pill-button').setAttribute('aria-expanded', menu.classList.contains('hidden') ? 'false' : 'true');
});
document.querySelector('#use-location-btn')?.addEventListener('click', requestUserLocation);
document.querySelector('#postal-code-btn')?.addEventListener('click', applyPostalCodeLocation);
document.querySelector('#clear-location-btn')?.addEventListener('click', clearLocation);
document.querySelector('#postal-code-input')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); applyPostalCodeLocation(); }
});

window.addEventListener('hashchange', () => {
  if (window.location.hash === '#about') renderAboutUs();
  else if (window.location.hash === '#mypickups') renderMyPickups();
});

const gridBtn = document.querySelector('#view-grid-btn');
const mapBtn = document.querySelector('#view-map-btn');
if (gridBtn && mapBtn) {
  gridBtn.addEventListener('click', () => {
    state.view = 'grid';
    gridBtn.classList.add('active'); gridBtn.setAttribute('aria-pressed', 'true');
    mapBtn.classList.remove('active'); mapBtn.setAttribute('aria-pressed', 'false');
    renderListings();
  });
  mapBtn.addEventListener('click', () => {
    state.view = 'map';
    mapBtn.classList.add('active'); mapBtn.setAttribute('aria-pressed', 'true');
    gridBtn.classList.remove('active'); gridBtn.setAttribute('aria-pressed', 'false');
    renderListings();
  });
}

document.querySelectorAll('.dietary-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('.dietary-pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    state.dietary = pill.dataset.dietary;
    renderListings();
  });
});

document.querySelector('#close-camera-btn')?.addEventListener('click', stopCameraScanner);
document.querySelector('#camera-cancel-btn')?.addEventListener('click', stopCameraScanner);
document.querySelector('#close-camera-backdrop')?.addEventListener('click', stopCameraScanner);

document.querySelector('#results-reset-btn')?.addEventListener('click', resetDiscoveryFilters);
document.querySelector('#empty-state')?.addEventListener('click', (event) => {
  if (event.target.closest('[data-reset-filters]')) resetDiscoveryFilters();
});

window.addEventListener('online', () => {
  state.isOffline = false;
  updateOfflineStatus();
  refreshListings().catch(() => {});
});

window.addEventListener('offline', () => {
  state.isOffline = true;
  updateOfflineStatus();
});

window.addEventListener('lastplate:offline', (event) => {
  const detail = event.detail || {};
  const prevCached = state.listingsFromCache;
  state.isOffline = Boolean(detail.offline) || !navigator.onLine;
  if (detail.path === '/api/listings') {
    state.listingsFromCache = Boolean(detail.cached);
  }
  updateOfflineStatus();
  if (prevCached !== state.listingsFromCache && state.listings.length > 0) {
    renderListings();
  }
});

document.querySelector('#sw-reload-btn')?.addEventListener('click', () => {
  if (pendingServiceWorker) {
    swReloadRequested = true;
    pendingServiceWorker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    window.location.reload();
  }
});

document.querySelector('#offline-retry-btn')?.addEventListener('click', async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    state.config = await api('/api/config');
    await refreshListings();
    if (!state.listingsFromCache) {
      state.isOffline = false;
      notify('Back online — listings refreshed.');
    } else {
      notify('Still offline. Showing cached listings.');
    }
  } catch (error) {
    notify(error.message || 'Still offline. Please try again.');
  } finally {
    updateOfflineStatus();
    btn.disabled = false;
    btn.textContent = 'Retry';
  }
});

// Activate preloaded Google Fonts asynchronously without inline onload handlers (preserves strict CSP).
const gfontsLink = document.querySelector('#gfonts-link');
if (gfontsLink && gfontsLink.rel === 'preload') {
  gfontsLink.rel = 'stylesheet';
}

setInterval(() => {
  if (state.view !== 'grid') return;
  document.querySelectorAll('.countdown-badge[data-pickup-by]').forEach((badge) => {
    const next = formatCountdown(badge.dataset.pickupBy);
    badge.classList.toggle('closing-soon', next.closingSoon);
    if (badge.textContent !== next.text) badge.textContent = next.text;
  });
}, 30000);

async function init() {
  updateOfflineStatus();
  try {
    loadUserLocation();
    updateLocationPill();
    state.config = await api('/api/config');
    if (!state.config.aiConfigured) document.querySelector('.ai-discovery-copy span').textContent = 'Preview only: add an OpenAI API key to enable live matching.';
    await Promise.all([syncBuyerPickups(), syncFavoriteShops()]);
    updatePickupsBadge();
    updateFavoritesBadge();
    await refreshListings();
    checkActiveDropAlerts();
    if (window.location.hash === '#about') renderAboutUs();
    else if (window.location.hash === '#mypickups') renderMyPickups();
  } catch (error) {
    notify(error.message);
  }
}

init();
