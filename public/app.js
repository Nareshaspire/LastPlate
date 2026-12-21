import {
  api,
  escapeHTML,
  formatDistanceText,
  formatMoney,
  getCountdownBadge,
  haversineKm,
  makeIdempotencyKey,
  resolvePostalCodeLocation
} from './js/utils.js';
import { fireConfetti, playCelebrationChime, playSuccessBeep } from './js/effects.js';
import { renderQRCodeSVG } from './js/qr.js';
import { startCameraScanner, stopCameraScanner } from './js/scanner.js';
import {
  getBuyerPickups,
  getFavoriteShops,
  saveBuyerPickup,
  saveFavoriteShopRemote,
  setFavoriteShops,
  syncBuyerPickups,
  syncFavoriteShops
} from './js/storage.js';

if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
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
  paypalLoaded: false,
  recommendations: [],
  userLocation: null
};

const grid = document.querySelector('#listing-grid');
const overlay = document.querySelector('#overlay');
const drawerContent = document.querySelector('#drawer-content');
const toast = document.querySelector('#toast');
let toastTimer;

const money = (amount) => formatMoney(amount, state.config?.currency || 'USD');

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

function getDistanceForListing(listing) {
  if (!state.userLocation || !Number.isFinite(Number(listing?.lat)) || !Number.isFinite(Number(listing?.lng))) return null;
  return haversineKm(state.userLocation.lat, state.userLocation.lng, Number(listing.lat), Number(listing.lng));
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
    if (parsed && Number.isFinite(Number(parsed.lat)) && Number.isFinite(Number(parsed.lng))) {
      state.userLocation = { ...parsed, source: parsed.source || 'saved' };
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

function initOrUpdateMap(listings) {
  const mapEl = document.querySelector('#map-view');
  if (!mapEl || typeof L === 'undefined') return;
  if (!leafletMap) {
    leafletMap = L.map('map-view', { center: [43.6495, -79.3905], zoom: 14, zoomControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors'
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
    const pinHtml = '<div class="custom-map-pin"><img src="/images/logo-icon.png" alt="pin" style="width:26px; height:26px; object-fit:contain; transform:rotate(45deg);"></div>';
    const customIcon = L.divIcon({ html: pinHtml, className: '', iconSize: [44, 44], iconAnchor: [22, 44], popupAnchor: [0, -42] });
    const popupHtml = `
      <div class="map-popup-card">
        ${listing.imageUrl ? `<img class="map-popup-img" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}">` : ''}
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
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then((perm) => {
        if (perm === 'granted') notify(`🔔 Notifications enabled for ${shopName}!`);
      });
    }
  }
  setFavoriteShops(favs);
  updateFavoritesBadge();

  if (btnEl) {
    btnEl.classList.toggle('active', active);
    btnEl.setAttribute('aria-pressed', String(active));
    if (btnEl.classList.contains('save-tag')) {
      btnEl.textContent = active ? '♥' : '♡';
    } else if (btnEl.id === 'drawer-toggle-alert') {
      btnEl.innerHTML = `<span>🔔</span> <b>${active ? 'Following for Drop Alerts ✓' : `Notify me when ${escapeHTML(shopName)} drops surplus`}</b>`;
    }
  }

  notify(active ? `🔔 Drop Alert Set: You will be notified when ${shopName} adds surplus!` : `Removed ${shopName} from your drop alerts.`);
  if (state.filter === 'Favorites') renderListings();
  await saveFavoriteShopRemote(shopName, active);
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
  document.querySelector('#empty-state').classList.toggle('hidden', visible.length > 0);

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
    const distanceText = `📍 ${escapeHTML(listing.distance || 'Distance unavailable')}`;
    return `<article class="listing-card" data-id="${escapeHTML(listing.id)}" tabindex="0" role="button" aria-label="View ${escapeHTML(listing.title)}">
      <div class="card-art ${categoryClass}">
        ${listing.imageUrl ? `<img class="card-photo" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}" loading="lazy" />` : ''}
        <div class="card-photo-overlay"></div>
        <div class="card-top-tags">
          <span class="category-tag">${escapeHTML(listing.category.toUpperCase())}</span>
          ${discount > 0 ? `<span class="discount-pill">Save ${discount}%</span>` : ''}
          ${countdown}
        </div>
        <span class="card-emoji card-emoji-fallback" aria-hidden="true">${escapeHTML(listing.image || '🥖')}</span>
        <button class="card-share-btn" type="button" aria-label="Share find" data-share-id="${escapeHTML(listing.id)}">🔗</button>
        <button class="save-tag ${favs.includes(listing.shop) ? 'active' : ''}" type="button" aria-label="Drop alert for ${escapeHTML(listing.shop)}" title="Get Drop Alerts for ${escapeHTML(listing.shop)}" data-favorite-shop="${escapeHTML(listing.shop)}">${favs.includes(listing.shop) ? '♥' : '♡'}</button>
        <div class="card-bottom-tags"><span class="distance-pill">${distanceText}</span></div>
      </div>
      <div class="card-body">
        <div class="card-shop-row">
          <span class="card-shop">${escapeHTML(listing.shop)}</span>
          <span class="card-rating">★ ${listing.rating || '4.9'} <small>(${listing.reviews || '42'})</small></span>
        </div>
        <div class="card-title-row">
          <h3 class="card-title">${escapeHTML(listing.title)}</h3>
          <div class="price"><strong>${money(listing.price)}</strong>${listing.originalValue ? `<del>${money(listing.originalValue)}</del>` : ''}</div>
        </div>
        <p class="card-description">${escapeHTML(listing.description)}</p>
        ${matches.has(String(listing.id)) ? `<div class="ai-match-reason"><span>✳</span> ${escapeHTML(matches.get(String(listing.id)))}</div>` : ''}
        <div class="card-meta">
          <span class="pickup-time"><span>◷</span> ${escapeHTML(listing.pickupBy)}</span>
          <span class="stock ${isUrgent ? 'urgency-stock' : ''}">${isUrgent ? `⚡ Only ${listing.quantity} left` : `${listing.quantity} left`}</span>
        </div>
      </div>
    </article>`;
  }).join('');

  grid.querySelectorAll('.card-photo').forEach((img) => {
    img.addEventListener('error', () => { img.style.display = 'none'; });
  });
}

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
  const card = event.target.closest('.listing-card');
  if (card) {
    event.preventDefault();
    openListing(card.dataset.id);
  }
});

drawerContent.addEventListener('click', async (event) => {
  const retryBtn = event.target.closest('[data-retry-delivery]');
  if (!retryBtn) return;
  try {
    await api(`/api/org/webhooks/${retryBtn.dataset.webhookId}/deliveries/${retryBtn.dataset.retryDelivery}/retry`, undefined, 'POST');
    notify('Webhook retry sent.');
    const container = document.querySelector(`#webhook-deliveries-${retryBtn.dataset.webhookId}`);
    if (container) await renderWebhookDeliveries(retryBtn.dataset.webhookId, container);
  } catch (error) {
    notify(error.message);
  }
});

function openDrawer() {
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  document.querySelector('#close-drawer').focus();
}

function closeDrawer() {
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  state.selected = null;
}

function openListing(id) {
  const listing = state.listings.find((item) => String(item.id) === String(id));
  if (!listing) return;
  state.selected = listing;
  state.quantity = 1;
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
      ${listing.imageUrl ? `<img class="drawer-photo" src="${escapeHTML(listing.imageUrl)}" alt="${escapeHTML(listing.title)}" loading="lazy" />` : ''}
      <div class="drawer-emoji-fallback" style="${listing.imageUrl ? 'display:none;' : ''}"><span>${escapeHTML(listing.image || '🥖')}</span></div>
      ${discount > 0 ? `<span class="drawer-discount-tag">Save ${discount}%</span>` : ''}
    </div>
    <div class="drawer-header-meta">
      <span class="drawer-shop-badge">🏪 <b>${escapeHTML(listing.shop)}</b></span>
      <span class="drawer-rating-badge">★ ${listing.rating || '4.9'} (${listing.reviews || '42'} reviews)</span>
    </div>
    <div class="drawer-alert-row">
      <button type="button" class="drawer-alert-btn ${isFav ? 'active' : ''}" id="drawer-toggle-alert">
        <span>🔔</span> <b>${isFav ? 'Following for Drop Alerts ✓' : `Notify me when ${escapeHTML(listing.shop)} drops surplus`}</b>
      </button>
    </div>
    <h2 class="drawer-title" id="drawer-title">${escapeHTML(listing.title)}</h2>
    <p class="drawer-desc">${escapeHTML(listing.description)}</p>
    <div class="drawer-impact-box">
      <span class="impact-icon">🌱</span>
      <div class="impact-text">
        <strong>Saves ~${listing.co2Saved || '2.1 kg'} CO₂ emissions</strong>
        <span>Rescuing this food prevents carbon waste and keeps fresh meals out of landfills.</span>
      </div>
    </div>
    <div class="drawer-tags">${tags}</div>
    <div class="detail-box">
      <div class="detail-line"><span>Pick up by</span><b>${escapeHTML(listing.pickupBy)}</b></div>
      <div class="detail-line"><span>Distance & walk</span><b>${escapeHTML(listing.distance || '0.5 km · 7 min walk')}</b></div>
      <div class="detail-line"><span>Address</span><b>${escapeHTML(listing.address || 'See shop for location')}</b></div>
      <div class="detail-line"><span>Availability</span><b class="${isUrgent ? 'urgency-stock' : ''}">${isUrgent ? `⚡ Only ${listing.quantity} left` : `${listing.quantity} left`}</b></div>
    </div>
    <div class="allergen-note"><b>Ingredients & allergens from the shop</b><br>${escapeHTML(listing.ingredients || 'Ask the shop directly about ingredients and allergens.')}</div>
    <button type="button" class="share-find-btn" id="drawer-share-find">🔗 Share this find with a friend</button>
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
    ${checkout}`;
  openDrawer();
  drawerContent.querySelector('.drawer-photo')?.addEventListener('error', (e) => {
    e.currentTarget.style.display = 'none';
    if (e.currentTarget.nextElementSibling) e.currentTarget.nextElementSibling.style.display = 'flex';
  });
  document.querySelector('#drawer-toggle-alert')?.addEventListener('click', (e) => toggleFavoriteShop(listing.shop, e.currentTarget));
  document.querySelector('#drawer-share-find')?.addEventListener('click', () => shareListing(listing.id));

  const updateQuantity = (next) => {
    state.quantity = Math.max(1, Math.min(listing.quantity, next));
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
  button.disabled = true;
  button.textContent = 'Saving your pickup…';
  try {
    const createKey = makeIdempotencyKey('order-create');
    const order = await api('/api/orders/create', { listingId: listing.id, quantity: state.quantity }, 'POST', { 'Idempotency-Key': createKey });
    const result = await api('/api/orders/capture', { orderId: order.id, checkoutToken: order.checkoutToken }, 'POST', { 'Idempotency-Key': `${createKey}:capture` });
    showSuccess(result, true);
  } catch (error) {
    notify(error.message);
    button.disabled = false;
    button.textContent = 'Reserve for pickup';
  }
}

async function showSuccess(result, demo) {
  playCelebrationChime();
  fireConfetti();
  const pickupCode = result.pickupCode || 'SAVED';
  const title = result.listing || state.selected?.title || 'Surplus bundle';
  const qrSVG = renderQRCodeSVG(pickupCode, 130);

  saveBuyerPickup({
    id: result.order?.id || Date.now(),
    pickupCode,
    title,
    shop: state.selected?.shop || 'Local shop',
    address: state.selected?.address || 'See shop for location',
    pickupBy: state.selected?.pickupBy || 'Today before closing',
    quantity: state.quantity || 1,
    price: (state.selected?.price || 0) * (state.quantity || 1),
    status: result.order?.status || 'reserved',
    demo: Boolean(demo),
    createdAt: new Date().toISOString()
  });
  updatePickupsBadge();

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
          <div><span>Shop</span><b>${escapeHTML(state.selected?.shop || 'Local shop')}</b></div>
          <div><span>Pick up by</span><b>${escapeHTML(state.selected?.pickupBy || 'Today, closing')}</b></div>
          <div><span>Quantity</span><b>${state.quantity || 1} bundle${(state.quantity || 1) === 1 ? '' : 's'}</b></div>
        </div>
      </div>
      <div class="pass-actions">
        <button class="button button-dark" id="done-button" style="width:100%;justify-content:center">Lovely, thanks <span>✓</span></button>
        <button class="button button-outline" id="view-pickups-btn" style="width:100%;justify-content:center;margin-top:8px">View all my pickups <span>↗</span></button>
      </div>
    </div>`;

  document.querySelector('#done-button').addEventListener('click', async () => { closeDrawer(); await refreshListings(); });
  document.querySelector('#view-pickups-btn').addEventListener('click', () => renderMyPickups());
}

async function mountPaypal(listing) {
  const mount = () => {
    if (!window.paypal || !document.querySelector('#paypal-buttons')) return;
    let activeCheckoutToken = null;
    let activeCreateKey = null;
    window.paypal.Buttons({
      style: { layout: 'vertical', shape: 'rect', label: 'paypal', height: 42 },
      createOrder: async () => {
        activeCreateKey = makeIdempotencyKey('pp-create');
        const created = await api('/api/orders/create', { listingId: listing.id, quantity: state.quantity }, 'POST', { 'Idempotency-Key': activeCreateKey });
        activeCheckoutToken = created.checkoutToken;
        return created.id;
      },
      onApprove: async (data) => {
        try {
          const result = await api('/api/orders/capture', { orderId: data.orderID, checkoutToken: activeCheckoutToken }, 'POST', { 'Idempotency-Key': `${activeCreateKey || makeIdempotencyKey('pp')}:capture` });
          showSuccess(result, false);
        } catch (error) {
          notify(error.message);
        }
      },
      onError: (error) => notify(error.message || 'PayPal checkout could not complete.')
    }).render('#paypal-buttons');
  };
  if (window.paypal) return mount();
  if (state.paypalLoaded) return;
  state.paypalLoaded = true;
  const script = document.createElement('script');
  script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(state.config.paypalClientId)}&currency=${encodeURIComponent(state.config.currency)}&intent=capture`;
  script.onload = mount;
  script.onerror = () => notify('Could not load PayPal sandbox checkout.');
  document.head.append(script);
}

function hasPermission(sessionData, perm) {
  return Array.isArray(sessionData?.permissions) && sessionData.permissions.includes(perm);
}

async function openListingForm(sessionData) {
  const user = sessionData?.user || sessionData;
  const orgName = sessionData?.activeOrg?.name || user?.name || 'Local Shop';
  let stores = [];
  try {
    stores = (await api('/api/org/stores')).stores || [];
  } catch {
    stores = [];
  }
  const defaultStore = stores[0] || null;
  const storeOptions = stores.map((s) => `<option value="${s.id}" data-address="${escapeHTML(s.address)}" data-pickup="${escapeHTML(s.defaultPickupBy || 'Today, 7:00 pm')}">${escapeHTML(s.name)}</option>`).join('');

  state.selected = null;
  drawerContent.innerHTML = `<div class="seller-head"><div class="eyebrow"><span class="eyebrow-dot"></span> FOR LOCAL SHOPS</div><h2 id="drawer-title">Make a little extra<br>go a little further.</h2><p>List your closing picks with a few quick details; the AI helper can draft the copy, and you stay in control before publishing.</p></div>
    <form id="seller-form">
      <label class="form-label" for="shop-name">Organization</label><input class="form-control" id="shop-name" name="shop" required value="${escapeHTML(orgName)}" readonly>
      ${stores.length ? `<label class="form-label" for="store-id">Store location</label><select class="form-control" id="store-id" name="storeId">${storeOptions}</select>` : ''}
      <div class="form-grid"><div><label class="form-label" for="category">Shop type</label><select class="form-control" id="category" name="category"><option>Bakery</option><option>Cafe</option><option>Market</option></select></div><div><label class="form-label" for="price">Offer price</label><input class="form-control" id="price" name="price" type="number" min="0.5" max="500" step="0.5" value="7.5" required></div></div>
      <label class="form-label" for="items">What’s in the surplus?</label>
      <div class="merchant-presets" role="group" aria-label="Quick surplus templates">
        <button type="button" class="preset-btn" data-preset="pastries">🥐 4 Croissants & Pastries</button>
        <button type="button" class="preset-btn" data-preset="bread">🥖 2 Sourdough Loaves</button>
        <button type="button" class="preset-btn" data-preset="lunch">🥪 3 Lunch Sandwiches</button>
        <button type="button" class="preset-btn" data-preset="treats">☕ 3 Cold Brews & Scones</button>
      </div>
      <textarea class="form-control" id="items" name="items" rows="3" placeholder="e.g. 2 croissants, 1 sourdough loaf, 3 morning buns" required></textarea><p class="form-help">The writing assistant reads your notes and helps draft a description, but you review it before publishing.</p>
      <div class="form-grid"><div><label class="form-label" for="original-value">Usual value per bundle</label><input class="form-control" id="original-value" name="originalValue" type="number" min="0" max="500" step="0.5" value="24" required></div><div><label class="form-label" for="quantity">Bundle quantity</label><input class="form-control" id="quantity" name="quantity" type="number" min="1" max="100" value="4" required></div></div>
      <div class="form-grid"><div><label class="form-label" for="pickup-by">Pick up by</label><input class="form-control" id="pickup-by" name="pickupBy" value="${escapeHTML(defaultStore?.defaultPickupBy || 'Today, 7:00 pm')}" required></div><div><label class="form-label" for="address">Pickup address</label><input class="form-control" id="address" name="address" value="${escapeHTML(defaultStore?.address || '12 King Street West')}" required></div></div>
      <label class="form-label" for="ingredients">Ingredients & allergen information</label><textarea class="form-control" id="ingredients" name="ingredients" rows="2" placeholder="Only include ingredient and allergen information you are confident about." required></textarea>
      <label class="form-label" for="notes">Other seller notes</label><input class="form-control" id="notes" name="notes" placeholder="e.g. packed in a paper bag">
      <div class="seller-actions"><button class="button button-outline" id="draft-button" type="button">✦ Draft with AI</button><button class="button button-dark" id="publish-button" type="submit">Publish find <span>↗</span></button></div>
      <div class="ai-status"><span class="ai-stars">✳</span><span id="ai-status-text">AI makes a first draft; you stay in control.</span></div><div id="seller-preview"></div>
    </form>`;
  openDrawer();
  if (!state.config?.aiConfigured) document.querySelector('#ai-status-text').textContent = 'Demo writing helper; add an API key for generated drafts.';

  const form = document.querySelector('#seller-form');
  const storeSelect = form.querySelector('#store-id');
  if (storeSelect) {
    storeSelect.addEventListener('change', () => {
      const selectedOpt = storeSelect.options[storeSelect.selectedIndex];
      if (selectedOpt?.dataset.address) form.querySelector('#address').value = selectedOpt.dataset.address;
      if (selectedOpt?.dataset.pickup) form.querySelector('#pickup-by').value = selectedOpt.dataset.pickup;
    });
  }
  const presets = {
    pastries: { items: '4 butter croissants, 2 pain au chocolat, 1 almond danish', val: 24, price: 7.5, cat: 'Bakery' },
    bread: { items: '2 country sourdough loaves, 1 sesame focaccia slab', val: 22, price: 6.5, cat: 'Bakery' },
    lunch: { items: '3 seasonal vegetarian deli sandwiches, 2 side market greens', val: 32, price: 9.5, cat: 'Cafe' },
    treats: { items: '3 cold brew bottles, 3 blueberry lemon scones', val: 26, price: 8, cat: 'Cafe' }
  };
  form.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = presets[btn.dataset.preset];
      if (!p) return;
      form.querySelector('#items').value = p.items;
      form.querySelector('#original-value').value = p.val;
      form.querySelector('#price').value = p.price;
      form.querySelector('#category').value = p.cat;
      notify('Template filled. Click "✦ Draft with AI" to generate the description!');
    });
  });

  const draftButton = document.querySelector('#draft-button');
  const priceInput = document.querySelector('#price');
  draftButton.addEventListener('click', async () => {
    const values = Object.fromEntries(new FormData(form).entries());
    if (!values.items || !values.shop) return notify('Add the shop name and surplus items first.');
    draftButton.disabled = true;
    draftButton.textContent = '✦ Writing your draft…';
    try {
      const draft = await api('/api/ai/draft', values);
      priceInput.value = Number(draft.suggestedPrice || priceInput.value).toFixed(2);
      document.querySelector('#ai-status-text').textContent = draft.note || 'Review the listing and set your price before publishing.';
      document.querySelector('#seller-preview').innerHTML = `<div class="seller-preview"><b>Review and edit your AI draft · suggested ${money(draft.suggestedPrice)}</b><label class="form-label" for="draft-title">Title</label><input class="form-control" id="draft-title" value="${escapeHTML(draft.title)}"><label class="form-label" for="draft-description">Description</label><textarea class="form-control" id="draft-description" rows="4">${escapeHTML(draft.description)}</textarea></div>`;
      form.dataset.tags = JSON.stringify(draft.tags || []);
      notify('Draft ready. Review it, then publish when it looks right.');
    } catch (error) {
      notify(error.message);
    } finally {
      draftButton.disabled = false;
      draftButton.innerHTML = '✦ Draft with AI';
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const approvedTitle = document.querySelector('#draft-title')?.value.trim();
    const approvedDescription = document.querySelector('#draft-description')?.value.trim();
    if (!approvedTitle || !approvedDescription) return notify('Draft the listing first so you can review it before publishing.');
    const values = Object.fromEntries(new FormData(form).entries());
    const tags = form.dataset.tags ? JSON.parse(form.dataset.tags) : [];
    const button = document.querySelector('#publish-button');
    button.disabled = true;
    button.textContent = 'Publishing…';
    try {
      await api('/api/listings', {
        ...values,
        tags,
        title: approvedTitle,
        description: approvedDescription,
        image: values.category === 'Bakery' ? '🥐' : values.category === 'Cafe' ? '☕' : '🥬'
      });
      await refreshListings();
      await openSeller();
      notify('Your surplus is on the menu.');
    } catch (error) {
      notify(error.message);
      button.disabled = false;
      button.innerHTML = 'Publish find <span>↗</span>';
    }
  });
}

function showSellerAuth(mode = 'login') {
  const isSignup = mode === 'signup';
  drawerContent.innerHTML = `<section class="seller-auth"><div class="eyebrow"><span class="eyebrow-dot"></span> ENTERPRISE MERCHANT PORTAL</div><h2>${isSignup ? 'Create your organization' : 'Welcome back'}</h2><p>${isSignup ? 'Onboard your shop or multi-store brand with RBAC, QR verification, and real-time analytics.' : 'Sign in to manage stores, team roles, listings, and pickup verification.'}</p>
    <form id="seller-auth-form">
      ${isSignup ? '<label class="form-label" for="seller-name">Shop or brand name</label><input class="form-control" id="seller-name" name="name" maxlength="120" autocomplete="organization" required>' : ''}
      <label class="form-label" for="seller-email">Email</label><input class="form-control" id="seller-email" name="email" type="email" autocomplete="email" required>
      <label class="form-label" for="seller-password">Password</label><input class="form-control" id="seller-password" name="password" type="password" minlength="8" maxlength="100" autocomplete="current-password" required>
      <button class="button button-dark" type="submit" style="width:100%;justify-content:center;margin-top:18px">${isSignup ? 'Create organization' : 'Sign in'} <span>↗</span></button>
    </form>
    <p class="seller-auth-switch">${isSignup ? 'Already have a merchant account?' : 'New to LastPlate?'} <button id="seller-auth-toggle" type="button">${isSignup ? 'Sign in' : 'Create an organization'}</button></p>
  </section>`;
  openDrawer();
  document.querySelector('#seller-auth-toggle').addEventListener('click', () => showSellerAuth(isSignup ? 'login' : 'signup'));
  document.querySelector('#seller-auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await api(`/api/auth/${isSignup ? 'signup' : 'login'}`, Object.fromEntries(new FormData(form).entries()));
      await openSeller();
    } catch (error) {
      notify(error.message);
      submit.disabled = false;
    }
  });
}

async function openSeller(activeTab = 'overview') {
  const tab = typeof activeTab === 'string' ? activeTab : 'overview';
  try {
    const sessionData = await api('/api/auth/me');
    await renderSellerDashboard(sessionData, tab);
  } catch (error) {
    if (error.message !== 'Authentication required.') return notify(error.message);
    showSellerAuth('login');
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
          <div><strong>${pickups.reduce((acc, t) => acc + (Number(t.quantity) || 1), 0)}</strong><span>Meals saved</span></div>
          <div><strong>$${(pickups.reduce((acc, t) => acc + (Number(t.quantity) || 1), 0) * 14.5).toFixed(0)}</strong><span>Dollars saved</span></div>
          <div><strong>${(pickups.reduce((acc, t) => acc + (Number(t.quantity) || 1), 0) * 2.45).toFixed(1)} kg</strong><span>CO₂ diverted</span></div>
        </div>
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
            <span class="demo-badge">${escapeHTML(ticket.status || (ticket.demo ? 'reserved' : 'paid'))}</span>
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
        </article>`).join('') : `
        <div class="empty-state" style="padding:40px 10px;">
          <div>🎟️</div>
          <h3>No active passes</h3>
          <p>When you reserve or buy a surplus bundle, your ticket and QR code will be saved right here.</p>
        </div>`}
    </div>`;
  openDrawer();
  document.querySelector('#share-my-impact-btn')?.addEventListener('click', async () => {
    const totalMeals = pickups.reduce((acc, t) => acc + (Number(t.quantity) || 1), 0);
    const text = `I've rescued ${totalMeals} meals and kept ${(totalMeals * 2.45).toFixed(1)} kg of CO₂ out of landfills using LastPlate! 🌱`;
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

async function renderWebhookDeliveries(webhookId, container) {
  try {
    const { deliveries } = await api(`/api/org/webhooks/${webhookId}/deliveries?limit=15`);
    if (!deliveries.length) {
      container.innerHTML = '<div class="seller-empty" style="margin-top:8px;">No deliveries yet.</div>';
      return;
    }
    container.innerHTML = deliveries.map((d) => `
      <div class="audit-log-row">
        <div>
          <span class="audit-action-pill">${escapeHTML(d.eventType)}</span>
          <span style="color:var(--muted);margin-left:6px;">${escapeHTML(d.status)} · attempt ${d.attempt}${d.statusCode ? ` · HTTP ${d.statusCode}` : ''}${d.error ? ` · ${escapeHTML(d.error)}` : ''}</span>
        </div>
        ${d.status !== 'delivered' ? `<button type="button" data-retry-delivery="${d.id}" data-webhook-id="${webhookId}">Retry</button>` : ''}
      </div>`).join('');
  } catch (error) {
    container.innerHTML = `<div class="seller-empty">${escapeHTML(error.message)}</div>`;
  }
}

async function renderSellerDashboard(sessionData, activeTab = 'overview') {
  try {
    const user = sessionData?.user || sessionData;
    const activeOrg = sessionData?.activeOrg || { name: user?.name, role: 'owner' };
    const canWriteListings = hasPermission(sessionData, 'listings:write');
    const canManageOrders = hasPermission(sessionData, 'orders:manage');
    const canManageStores = hasPermission(sessionData, 'stores:manage');
    const canManageMembers = hasPermission(sessionData, 'members:manage');
    const canViewAnalytics = hasPermission(sessionData, 'analytics:read');
    const canViewAudit = hasPermission(sessionData, 'audit:read');
    const canManageApiKeys = hasPermission(sessionData, 'apikeys:manage');
    const canManageWebhooks = hasPermission(sessionData, 'webhooks:manage');

    const [listingResult, orderResult, orgResult, analyticsResult, membersResult, auditResult, keysResult, hooksResult] = await Promise.all([
      api('/api/seller/listings'),
      api('/api/seller/orders'),
      api('/api/org').catch(() => ({ stores: [] })),
      canViewAnalytics ? api('/api/org/analytics').catch(() => null) : Promise.resolve(null),
      canManageMembers ? api('/api/org/members').catch(() => ({ members: [] })) : Promise.resolve({ members: [] }),
      canViewAudit ? api('/api/org/audit-logs?limit=25').catch(() => ({ logs: [] })) : Promise.resolve({ logs: [] }),
      canManageApiKeys ? api('/api/org/api-keys').catch(() => ({ apiKeys: [] })) : Promise.resolve({ apiKeys: [] }),
      canManageWebhooks ? api('/api/org/webhooks').catch(() => ({ webhooks: [] })) : Promise.resolve({ webhooks: [] })
    ]);

    const listings = listingResult.listings || [];
    const orders = orderResult.orders || [];
    const stores = orgResult.stores || [];
    const members = membersResult.members || [];
    const auditLogs = auditResult.logs || [];
    const apiKeys = keysResult.apiKeys || [];
    const webhooks = hooksResult.webhooks || [];

    const activeCount = listings.filter((listing) => listing.status === 'active').length;
    const pendingCount = orders.filter((order) => ['reserved', 'paid', 'ready'].includes(order.status)).length;
    const analytics = analyticsResult?.analytics || {
      recoveredRevenue: orders.filter((o) => o.status !== 'cancelled').reduce((acc, o) => acc + Number(o.total || 0), 0),
      mealsRescued: orders.filter((o) => o.status !== 'cancelled').reduce((acc, o) => acc + Number(o.quantity || 1), 0),
      fulfillmentRate: 100
    };

    const orgSwitcherHtml = (sessionData.memberships?.length || 0) > 1
      ? `<select id="org-switcher" class="form-control" style="max-width:220px;margin-top:8px;">${sessionData.memberships.map((m) => `<option value="${m.organizationId}" ${m.organizationId === activeOrg.id ? 'selected' : ''}>${escapeHTML(m.name)} (${escapeHTML(m.role)})</option>`).join('')}</select>`
      : '';

    drawerContent.innerHTML = `<section class="seller-dashboard">
      <div class="seller-dashboard-head">
        <div>
          <div class="eyebrow"><span class="eyebrow-dot"></span> ENTERPRISE CONSOLE</div>
          <h2>${escapeHTML(activeOrg.name || user?.name || 'Your organization')} <span class="enterprise-role-badge">${escapeHTML(activeOrg.role || 'owner')}</span></h2>
          <p>${escapeHTML(user?.email || '')} · ${activeCount} active listing${activeCount === 1 ? '' : 's'} · ${pendingCount} pending pickup${pendingCount === 1 ? '' : 's'}</p>
          ${orgSwitcherHtml}
        </div>
        <div class="seller-dashboard-actions">
          ${canWriteListings ? '<button id="dashboard-add-listing" type="button">＋ Add listing</button>' : ''}
          <a href="/flyer.html" target="_blank" rel="noopener" class="seller-kit-btn" title="Print Counter Table Tent & Kit">📄 Counter Kit</a>
          <button id="seller-logout" type="button">Sign out</button>
        </div>
      </div>

      <div class="enterprise-tabs" role="tablist">
        <button type="button" class="enterprise-tab ${activeTab === 'overview' ? 'active' : ''}" data-tab="overview">Overview & POS</button>
        <button type="button" class="enterprise-tab ${activeTab === 'stores' ? 'active' : ''}" data-tab="stores">Stores (${stores.length})</button>
        ${canManageMembers ? `<button type="button" class="enterprise-tab ${activeTab === 'team' ? 'active' : ''}" data-tab="team">Team & Roles (${members.length})</button>` : ''}
        ${(canViewAudit || canManageApiKeys || canManageWebhooks) ? `<button type="button" class="enterprise-tab ${activeTab === 'audit' ? 'active' : ''}" data-tab="audit">Audit & API</button>` : ''}
      </div>

      <div class="enterprise-panel ${activeTab === 'overview' ? '' : 'hidden'}" data-panel="overview">
        <div class="seller-revenue-card">
          <div class="seller-revenue-head"><span class="revenue-icon">💰</span><div><h4>Organization Revenue & Waste Diverted</h4><p>Live database metrics across ${stores.length || 1} store location${stores.length === 1 ? '' : 's'}:</p></div></div>
          <div class="seller-revenue-grid">
            <div class="revenue-stat-box"><strong>${money(analytics.recoveredRevenue)}</strong><span>Recovered revenue</span></div>
            <div class="revenue-stat-box"><strong>${analytics.mealsRescued}</strong><span>Meals rescued</span></div>
            <div class="revenue-stat-box"><strong>${analytics.fulfillmentRate}%</strong><span>Pickup fulfillment</span></div>
          </div>
        </div>
        <div class="seller-verify-card">
          <div class="seller-verify-head">
            <div class="seller-verify-title-row"><h4>Counter Pickup Verification</h4><button type="button" class="button-scanner-action" id="scan-qr-btn">📷 <span>Scan Camera Pass</span></button></div>
            <p>Scan buyer's QR code pass or enter their pickup code to complete hand-off:</p>
          </div>
          <form id="seller-verify-form" class="seller-verify-form">
            <input id="verify-input" class="form-control" placeholder="Enter code, e.g. LP-A1B2C3D4" maxlength="16" autocomplete="off" required>
            <button class="button button-dark" type="submit" id="verify-submit">Verify <span>✓</span></button>
          </form>
          <div id="verify-feedback" class="verify-feedback hidden"></div>
        </div>
        <section class="seller-dashboard-section">
          <h3>Listings</h3>
          <div class="seller-dashboard-list">${listings.length ? listings.map((listing) => `<article class="seller-dashboard-item"><div><h4>${escapeHTML(listing.title)}</h4><p>${escapeHTML(listing.storeName || listing.shop)} · ${escapeHTML(listing.category)} · ${listing.quantity} left · ${escapeHTML(listing.pickupBy)}</p></div><div class="seller-item-actions">${canWriteListings ? `<button type="button" data-listing-${listing.status === 'active' ? 'deactivate' : 'activate'}="${listing.id}">${listing.status === 'active' ? 'Mark sold out' : 'Reopen listing'}</button>` : ''}</div></article>`).join('') : '<div class="seller-empty">No listings yet. Add one to put surplus on the menu.</div>'}</div>
        </section>
        <section class="seller-dashboard-section">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;"><h3 style="margin:0;">Pickup orders</h3><a href="/api/org/orders/export" class="seller-dashboard-link">Export CSV ↗</a></div>
          <div class="seller-dashboard-list">${orders.length ? orders.map((order) => `<article class="seller-dashboard-item"><div><h4>${escapeHTML(order.title || order.listingTitle || 'Pickup order')}</h4><p><span class="seller-order-code">${escapeHTML(order.pickupCode || '—')}</span> · ${escapeHTML(order.status)} · ${money(order.total || 0)}${order.storeName ? ` · ${escapeHTML(order.storeName)}` : ''}</p></div><div class="seller-order-actions">${canManageOrders ? `<button type="button" data-order-picked-up="${order.id}" ${['picked_up', 'cancelled', 'expired'].includes(order.status) ? 'disabled' : ''}>Mark picked up</button><button type="button" data-order-cancel="${order.id}" ${['picked_up', 'cancelled', 'expired'].includes(order.status) ? 'disabled' : ''}>Cancel</button>` : ''}</div></article>`).join('') : '<div class="seller-empty">No pickup orders yet.</div>'}</div>
        </section>
      </div>

      <div class="enterprise-panel ${activeTab === 'stores' ? '' : 'hidden'}" data-panel="stores">
        <div class="seller-dashboard-list">${stores.map((store) => `<article class="seller-dashboard-item"><div><h4>${escapeHTML(store.name)}</h4><p>${escapeHTML(store.address)}${store.postalCode ? ` · ${escapeHTML(store.postalCode)}` : ''} · Default pickup: ${escapeHTML(store.defaultPickupBy)}</p></div><span class="enterprise-role-badge">${escapeHTML(store.status)}</span></article>`).join('')}</div>
        ${canManageStores ? `<div class="enterprise-card" style="margin-top:18px;"><h4>Add New Store Location</h4><form id="add-store-form" class="enterprise-inline-form"><div class="enterprise-inline-grid"><input class="form-control" name="name" placeholder="Location name (e.g. Queen West)" required><input class="form-control" name="address" placeholder="Street address" required></div><div class="enterprise-inline-grid"><input class="form-control" name="postalCode" placeholder="Postal code (e.g. M5V 2T6)"><input class="form-control" name="defaultPickupBy" value="Today, 7:00 pm" placeholder="Default pickup window"></div><button class="button button-dark" type="submit">Create store <span>↗</span></button></form></div>` : ''}
      </div>

      ${canManageMembers ? `<div class="enterprise-panel ${activeTab === 'team' ? '' : 'hidden'}" data-panel="team">
        <div class="seller-dashboard-list">${members.map((m) => `<article class="seller-dashboard-item"><div><h4>${escapeHTML(m.name)} <span class="enterprise-role-badge">${escapeHTML(m.role)}</span></h4><p>${escapeHTML(m.email)} · ${escapeHTML(m.storeName)} · ${escapeHTML(m.status)}</p></div><div class="seller-item-actions">${m.userId !== user.id ? `<button type="button" data-toggle-member="${m.id}" data-next-status="${m.status === 'active' ? 'disabled' : 'active'}">${m.status === 'active' ? 'Disable' : 'Activate'}</button><button type="button" data-remove-member="${m.id}">Remove</button>` : ''}</div></article>`).join('')}</div>
        <div class="enterprise-card" style="margin-top:18px;"><h4>Add Staff Member</h4><form id="add-member-form" class="enterprise-inline-form"><div class="enterprise-inline-grid"><input class="form-control" name="name" placeholder="Full name" required><input class="form-control" name="email" type="email" placeholder="staff@shop.com" required></div><div class="enterprise-inline-grid"><input class="form-control" name="password" type="password" minlength="8" placeholder="Initial password (min 8 chars)" required><select class="form-control" name="role"><option value="cashier">Cashier (POS verify only)</option><option value="manager">Manager (Stores & listings)</option><option value="owner">Owner (Full admin)</option></select></div><select class="form-control" name="storeId"><option value="">All organization stores</option>${stores.map((s) => `<option value="${s.id}">${escapeHTML(s.name)}</option>`).join('')}</select><button class="button button-dark" type="submit">Add team member <span>↗</span></button></form></div>
      </div>` : ''}

      ${(canViewAudit || canManageApiKeys || canManageWebhooks) ? `<div class="enterprise-panel ${activeTab === 'audit' ? '' : 'hidden'}" data-panel="audit">
        ${canManageApiKeys ? `<div class="enterprise-card"><h4>POS & ERP API Keys</h4><p style="margin:0 0 10px;color:var(--muted);font-size:13.5px;">Issue scoped bearer keys for POS integrations. <a href="/api/docs" target="_blank" rel="noopener" class="seller-dashboard-link">OpenAPI Docs ↗</a></p><form id="create-apikey-form" class="enterprise-inline-form" style="grid-template-columns:1fr auto;"><input class="form-control" name="name" placeholder="Key label (e.g. Square POS Bridge)" required><button class="button button-dark" type="submit">Generate Key</button></form><div id="new-apikey-reveal"></div><div class="seller-dashboard-list" style="margin-top:12px;">${apiKeys.length ? apiKeys.map((k) => `<article class="seller-dashboard-item"><div><h4>${escapeHTML(k.name)}</h4><p><code>${escapeHTML(k.prefix)}…</code> · ${k.active ? 'Active' : 'Revoked'}</p></div><div class="seller-item-actions">${k.active ? `<button type="button" data-revoke-key="${k.id}">Revoke</button>` : ''}</div></article>`).join('') : '<div class="seller-empty">No API keys created yet.</div>'}</div></div>` : ''}
        ${canManageWebhooks ? `<div class="enterprise-card"><h4>Outbound Webhooks (HMAC-SHA256)</h4><form id="create-webhook-form" class="enterprise-inline-form" style="grid-template-columns:1fr auto;"><input class="form-control" name="url" type="url" placeholder="https://your-pos.example.com/webhooks/lastplate" required><button class="button button-dark" type="submit">Add Webhook</button></form><div id="new-webhook-reveal"></div><div class="seller-dashboard-list" style="margin-top:12px;">${webhooks.length ? webhooks.map((w) => `<article class="seller-dashboard-item" style="flex-direction:column;align-items:stretch;"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;"><div><h4>${escapeHTML(w.url)}</h4><p>${escapeHTML((w.events || []).join(', '))}</p></div><div class="seller-item-actions"><button type="button" data-view-deliveries="${w.id}">Deliveries</button><button type="button" data-delete-webhook="${w.id}">Delete</button></div></div><div id="webhook-deliveries-${w.id}"></div></article>`).join('') : '<div class="seller-empty">No webhooks configured yet.</div>'}</div></div>` : ''}
        ${canViewAudit ? `<div class="enterprise-card"><h4>Recent Audit Trail</h4><div class="seller-dashboard-list">${auditLogs.length ? auditLogs.map((log) => `<div class="audit-log-row"><div><span class="audit-action-pill">${escapeHTML(log.action)}</span> <span style="color:var(--muted);margin-left:6px;">${escapeHTML(log.actorEmail || 'system')}</span></div><span style="color:var(--muted);white-space:nowrap;">${escapeHTML(new Date(log.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span></div>`).join('') : '<div class="seller-empty">No audit events recorded yet.</div>'}</div></div>` : ''}
      </div>` : ''}
    </section>`;
    openDrawer();

    drawerContent.querySelectorAll('.enterprise-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const target = tabBtn.dataset.tab;
        drawerContent.querySelectorAll('.enterprise-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
        drawerContent.querySelectorAll('.enterprise-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== target));
      });
    });

    document.querySelector('#org-switcher')?.addEventListener('change', async (e) => {
      await api('/api/auth/switch-org', { organizationId: Number(e.target.value) });
      await openSeller('overview');
    });
    document.querySelector('#dashboard-add-listing')?.addEventListener('click', () => openListingForm(sessionData));
    document.querySelector('#seller-logout')?.addEventListener('click', async () => {
      try { await api('/api/auth/logout', undefined, 'POST'); showSellerAuth('login'); } catch (error) { notify(error.message); }
    });
    document.querySelector('#scan-qr-btn')?.addEventListener('click', () => {
      startCameraScanner(async (code) => {
        notify(`Detected QR pass: ${code}`);
        const input = document.querySelector('#verify-input');
        if (input) input.value = code;
        document.querySelector('#seller-verify-form')?.requestSubmit();
      }, notify);
    });
    document.querySelector('#seller-verify-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.querySelector('#verify-input');
      const feedback = document.querySelector('#verify-feedback');
      const submitBtn = document.querySelector('#verify-submit');
      const code = input.value.trim().toUpperCase();
      if (!code) return;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Verifying…';
      feedback.className = 'verify-feedback hidden';
      try {
        const res = await api('/api/seller/orders/verify', { pickupCode: code });
        playSuccessBeep();
        fireConfetti();
        feedback.className = 'verify-feedback success';
        feedback.innerHTML = `<b>✓ Verified:</b> ${escapeHTML(res.message)}`;
        input.value = '';
        notify('Pickup verified successfully!');
        setTimeout(() => openSeller('overview'), 1600);
      } catch (err) {
        feedback.className = 'verify-feedback error';
        feedback.innerHTML = `<b>✕ Not Verified:</b> ${escapeHTML(err.message)}`;
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = 'Verify <span>✓</span>';
      }
    });

    drawerContent.querySelectorAll('[data-listing-deactivate], [data-listing-activate]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = button.dataset.listingDeactivate || button.dataset.listingActivate;
        const status = button.dataset.listingDeactivate ? 'inactive' : 'active';
        try { await api(`/api/listings/${id}`, { status }, 'PATCH'); await refreshListings(); await openSeller('overview'); } catch (error) { notify(error.message); }
      });
    });
    drawerContent.querySelectorAll('[data-order-picked-up], [data-order-cancel]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = button.dataset.orderPickedUp || button.dataset.orderCancel;
        const status = button.dataset.orderPickedUp ? 'picked_up' : 'cancelled';
        try { await api(`/api/orders/${id}/status`, { status }, 'PATCH'); await refreshListings(); await openSeller('overview'); } catch (error) { notify(error.message); }
      });
    });
    document.querySelector('#add-store-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/api/org/stores', Object.fromEntries(new FormData(e.currentTarget).entries())); notify('Store location added!'); await openSeller('stores'); } catch (error) { notify(error.message); }
    });
    document.querySelector('#add-member-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = Object.fromEntries(new FormData(e.currentTarget).entries());
      if (!raw.storeId) delete raw.storeId;
      try { await api('/api/org/members', raw); notify('Team member added!'); await openSeller('team'); } catch (error) { notify(error.message); }
    });
    drawerContent.querySelectorAll('[data-toggle-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { await api(`/api/org/members/${btn.dataset.toggleMember}`, { status: btn.dataset.nextStatus }, 'PATCH'); await openSeller('team'); } catch (error) { notify(error.message); }
      });
    });
    drawerContent.querySelectorAll('[data-remove-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { await api(`/api/org/members/${btn.dataset.removeMember}`, undefined, 'DELETE'); await openSeller('team'); } catch (error) { notify(error.message); }
      });
    });
    document.querySelector('#create-apikey-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/org/api-keys', Object.fromEntries(new FormData(e.currentTarget).entries()));
        document.querySelector('#new-apikey-reveal').innerHTML = `<div class="enterprise-secret-box"><strong>Copy your API key now (shown only once):</strong><code>${escapeHTML(res.secret)}</code></div>`;
        notify('API key generated.');
      } catch (error) { notify(error.message); }
    });
    drawerContent.querySelectorAll('[data-revoke-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { await api(`/api/org/api-keys/${btn.dataset.revokeKey}`, undefined, 'DELETE'); await openSeller('audit'); } catch (error) { notify(error.message); }
      });
    });
    document.querySelector('#create-webhook-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/org/webhooks', Object.fromEntries(new FormData(e.currentTarget).entries()));
        document.querySelector('#new-webhook-reveal').innerHTML = `<div class="enterprise-secret-box"><strong>Webhook HMAC signing secret (shown once):</strong><code>${escapeHTML(res.signingSecret)}</code></div>`;
        notify('Webhook registered.');
      } catch (error) { notify(error.message); }
    });
    drawerContent.querySelectorAll('[data-view-deliveries]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const container = document.querySelector(`#webhook-deliveries-${btn.dataset.viewDeliveries}`);
        if (container) await renderWebhookDeliveries(btn.dataset.viewDeliveries, container);
      });
    });
    drawerContent.querySelectorAll('[data-delete-webhook]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { await api(`/api/org/webhooks/${btn.dataset.deleteWebhook}`, undefined, 'DELETE'); await openSeller('audit'); } catch (error) { notify(error.message); }
      });
    });
  } catch (error) {
    if (error.message === 'Authentication required.') return showSellerAuth('login');
    notify(error.message);
  }
}

async function refreshListings() {
  state.listings = await api('/api/listings');
  renderListings();
}

function renderAboutUs() {
  state.selected = null;
  drawerContent.innerHTML = `
    <div class="about-drawer-head">
      <img src="/images/logo.png" alt="LastPlate" style="max-height: 84px; width: auto; display: block; margin: 0 0 16px;">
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
  document.querySelectorAll('.filter').forEach((item) => item.classList.remove('active'));
  button.classList.add('active');
  state.filter = button.dataset.filter;
  state.recommendations = [];
  document.querySelector('#ai-results').classList.add('hidden');
  renderListings();
}));

document.querySelector('#ai-search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = document.querySelector('#ai-query').value.trim();
  if (!query) return;
  const button = document.querySelector('#ai-search-button');
  const results = document.querySelector('#ai-results');
  button.disabled = true;
  button.textContent = 'Finding a good fit…';
  results.classList.add('hidden');
  state.recommendations = [];
  renderListings();
  try {
    const data = await api('/api/ai/recommend', { query });
    state.recommendations = data.recommendations || [];
    results.className = 'ai-results';
    results.innerHTML = `<p>${escapeHTML(data.message)}${state.recommendations.length ? ` <b>${state.recommendations.length} match${state.recommendations.length === 1 ? '' : 'es'} below.</b>` : ''}</p><button type="button" id="clear-ai-results">Clear</button>`;
    document.querySelector('#clear-ai-results')?.addEventListener('click', () => { state.recommendations = []; results.classList.add('hidden'); renderListings(); });
    renderListings();
  } catch (error) {
    results.className = 'ai-results error';
    results.innerHTML = `<p>${escapeHTML(error.message)}</p><button type="button" id="dismiss-ai-error">Dismiss</button>`;
    document.querySelector('#dismiss-ai-error')?.addEventListener('click', () => results.classList.add('hidden'));
  } finally {
    button.disabled = false;
    button.innerHTML = 'Find my match <span>↗</span>';
    results.classList.remove('hidden');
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

document.querySelector('#open-seller').addEventListener('click', openSeller);
document.querySelector('#open-seller-lower').addEventListener('click', openSeller);
document.querySelector('#open-my-pickups')?.addEventListener('click', renderMyPickups);
document.querySelector('#open-about')?.addEventListener('click', (e) => {
  e.preventDefault();
  history.pushState(null, '', '#about');
  renderAboutUs();
});
document.querySelector('#close-drawer').addEventListener('click', closeDrawer);
overlay.addEventListener('click', (event) => { if (event.target === overlay) closeDrawer(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && overlay.classList.contains('open')) closeDrawer(); });

document.addEventListener('click', (event) => {
  const locationPicker = document.querySelector('#location-picker');
  if (locationPicker && !locationPicker.contains(event.target)) toggleLocationMenu(false);
});
document.querySelector('#location-pill-button')?.addEventListener('click', (event) => {
  event.stopPropagation();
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
  gridBtn.addEventListener('click', () => { state.view = 'grid'; gridBtn.classList.add('active'); mapBtn.classList.remove('active'); renderListings(); });
  mapBtn.addEventListener('click', () => { state.view = 'map'; mapBtn.classList.add('active'); gridBtn.classList.remove('active'); renderListings(); });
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

setInterval(() => { if (state.view === 'grid') renderListings(); }, 30000);

async function init() {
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
  } catch (error) {
    notify(error.message);
  }
}

init();
