import { api, escapeHTML } from './utils.js';
import { fireConfetti, playSuccessBeep } from './effects.js';
import { ensureSellerStylesLoaded } from './lazy-assets.js';
import { startCameraScanner } from './scanner.js';

const PRESETS = {
  pastries: { items: '4 butter croissants, 2 pain au chocolat, 1 almond danish', val: 24, price: 7.5, cat: 'Bakery' },
  bread: { items: '2 country sourdough loaves, 1 sesame focaccia slab', val: 22, price: 6.5, cat: 'Bakery' },
  lunch: { items: '3 seasonal vegetarian deli sandwiches, 2 side market greens', val: 32, price: 9.5, cat: 'Cafe' },
  treats: { items: '3 cold brew bottles, 3 blueberry lemon scones', val: 26, price: 8, cat: 'Cafe' }
};

function hasPermission(sessionData, perm) {
  return Array.isArray(sessionData?.permissions) && sessionData.permissions.includes(perm);
}

export function createSellerConsole({
  drawerContent,
  openDrawer,
  notify,
  money,
  formatStatusLabel,
  getConfig,
  clearSelection,
  refreshListings
}) {
  let currentSession = null;
  let verifyRefreshTimer = null;
  let sellerReqId = 0;

  function clearVerifyRefreshTimer() {
    if (verifyRefreshTimer) {
      clearTimeout(verifyRefreshTimer);
      verifyRefreshTimer = null;
    }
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

    clearSelection();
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
        <fieldset class="dietary-fieldset"><legend class="form-label">Dietary tags (only select what your shop confirms)</legend><div class="dietary-checkbox-grid"><label class="dietary-check"><input type="checkbox" name="dietary" value="Vegan"> Vegan</label><label class="dietary-check"><input type="checkbox" name="dietary" value="Vegetarian"> Vegetarian</label><label class="dietary-check"><input type="checkbox" name="dietary" value="Gluten-Free"> Gluten-Free</label><label class="dietary-check"><input type="checkbox" name="dietary" value="Halal"> Halal</label></div></fieldset>
        <label class="form-label" for="notes">Other seller notes</label><input class="form-control" id="notes" name="notes" placeholder="e.g. packed in a paper bag">
        <label class="allergen-confirm-check"><input type="checkbox" id="allergen-confirm" name="allergenConfirmed" required><span>I confirm the ingredients, allergen notes, dietary tags, and any AI-drafted copy are accurate for this bundle (<a href="/terms.html" target="_blank" rel="noopener">Merchant Terms</a>).</span></label>
        <div class="seller-actions"><button class="button button-outline" id="draft-button" type="button">✦ Draft with AI</button><button class="button button-dark" id="publish-button" type="submit">Publish find <span>↗</span></button></div>
        <div class="ai-status"><span class="ai-stars">✳</span><span id="ai-status-text">AI makes a first draft; you stay in control.</span></div><div id="seller-preview"></div>
      </form>`;
    openDrawer();
    if (!getConfig()?.aiConfigured) {
      document.querySelector('#ai-status-text').textContent = 'Demo writing helper; add an API key for generated drafts.';
    }

    const form = document.querySelector('#seller-form');
    const storeSelect = form.querySelector('#store-id');
    storeSelect?.addEventListener('change', () => {
      const selectedOpt = storeSelect.options[storeSelect.selectedIndex];
      if (selectedOpt?.dataset.address) form.querySelector('#address').value = selectedOpt.dataset.address;
      if (selectedOpt?.dataset.pickup) form.querySelector('#pickup-by').value = selectedOpt.dataset.pickup;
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
      const formData = new FormData(form);
      const values = Object.fromEntries(formData.entries());
      const dietary = formData.getAll('dietary').map(String);
      if (!form.querySelector('#allergen-confirm')?.checked) {
        return notify('Confirm ingredients, allergens, and dietary tags before publishing.');
      }
      const approvedTitle = document.querySelector('#draft-title')?.value.trim() || `${values.category || 'Surplus'} Bundle`;
      const approvedDescription = document.querySelector('#draft-description')?.value.trim() || String(values.items || '').trim();
      if (approvedDescription.length < 10) {
        return notify('Add at least 10 characters describing what is inside (or tap "Draft with AI").');
      }
      let tags = [];
      if (form.dataset.tags) {
        try {
          const parsed = JSON.parse(form.dataset.tags);
          if (Array.isArray(parsed)) tags = parsed;
        } catch {
          tags = [];
        }
      }
      const button = document.querySelector('#publish-button');
      button.disabled = true;
      button.textContent = 'Publishing…';
      try {
        await api('/api/listings', {
          ...values,
          tags,
          dietary,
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
    sellerReqId += 1;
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

  async function renderSellerDashboard(sessionData, activeTab = 'overview', reqId = sellerReqId) {
    currentSession = sessionData;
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
    if (reqId !== sellerReqId) return;

    const listings = listingResult.listings || [];
    const orders = orderResult.orders || [];
    const stores = orgResult.stores || [];
    const members = membersResult.members || [];
    const auditLogs = auditResult.logs || [];
    const apiKeys = keysResult.apiKeys || [];
    const webhooks = hooksResult.webhooks || [];

    const activeCount = listings.filter((listing) => listing.status === 'active').length;
    const pendingCount = orders.filter((order) => ['reserved', 'paid', 'ready'].includes(order.status)).length;
    const attentionCount = orders.filter((order) => ['manual_review', 'refund_pending', 'capturing'].includes(order.status)).length;
    const completedCount = orders.filter((order) => ['picked_up', 'cancelled', 'expired'].includes(order.status)).length;
    const analytics = analyticsResult?.analytics || {
      recoveredRevenue: orders.filter((o) => o.status !== 'cancelled').reduce((acc, o) => acc + Number(o.total || 0), 0),
      mealsRescued: orders.filter((o) => o.status !== 'cancelled').reduce((acc, o) => acc + (Number.isFinite(Number(o.quantity)) ? Number(o.quantity) : 0), 0),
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
          <div class="seller-dashboard-list">${listings.length ? listings.map((listing) => `<article class="seller-dashboard-item seller-listing-item" data-listing-card="${listing.id}"><div class="seller-listing-main"><div><h4>${escapeHTML(listing.title)}</h4><p>${escapeHTML(listing.storeName || listing.shop)} · ${escapeHTML(listing.category)} · ${money(listing.price)} · ${listing.quantity} left · ${escapeHTML(listing.pickupBy)}</p></div><div class="seller-item-actions">${canWriteListings ? `<button type="button" data-listing-edit="${listing.id}">Edit</button><button type="button" data-listing-repost="${listing.id}">Repost</button><button type="button" data-listing-${listing.status === 'active' ? 'deactivate' : 'activate'}="${listing.id}">${listing.status === 'active' ? 'Mark sold out' : 'Reopen'}</button>` : ''}</div></div>${canWriteListings ? `<form class="listing-inline-edit hidden" data-edit-form="${listing.id}"><label><span>Price</span><input class="form-control" name="price" type="number" min="0.5" max="500" step="0.5" value="${Number(listing.price || 0)}" required></label><label><span>Qty</span><input class="form-control" name="quantity" type="number" min="0" max="100" step="1" value="${Number(listing.quantity || 0)}" required></label><label><span>Pick up by</span><input class="form-control" name="pickupBy" value="${escapeHTML(listing.pickupBy || '')}" required></label><div class="listing-inline-edit-actions"><button type="submit" class="button button-dark">Save</button><button type="button" data-listing-edit-cancel="${listing.id}">Cancel</button></div></form>` : ''}</article>`).join('') : '<div class="seller-empty">No listings yet. Add one to put surplus on the menu.</div>'}</div>
        </section>
        <section class="seller-dashboard-section">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;"><h3 style="margin:0;">Pickup orders</h3><a href="/api/org/orders/export" class="seller-dashboard-link">Export CSV ↗</a></div>
          ${attentionCount > 0 ? `<div class="order-ops-alert" role="status"><strong>${attentionCount} order${attentionCount === 1 ? '' : 's'} need${attentionCount === 1 ? 's' : ''} attention</strong> (payment verification, refund in progress, or manual review).</div>` : ''}
          <div class="order-filter-pills" role="group" aria-label="Filter pickup orders">
            <button type="button" class="order-filter-pill active" data-order-filter="all" aria-pressed="true">All (${orders.length})</button>
            <button type="button" class="order-filter-pill" data-order-filter="active" aria-pressed="false">Active (${pendingCount})</button>
            <button type="button" class="order-filter-pill${attentionCount > 0 ? ' has-alert' : ''}" data-order-filter="attention" aria-pressed="false">Needs attention (${attentionCount})</button>
            <button type="button" class="order-filter-pill" data-order-filter="completed" aria-pressed="false">Completed (${completedCount})</button>
          </div>
          <div class="seller-dashboard-list" id="seller-orders-list">${orders.length ? orders.map((order) => {
            const group = ['manual_review', 'refund_pending', 'capturing'].includes(order.status)
              ? 'attention'
              : ['picked_up', 'cancelled', 'expired'].includes(order.status)
                ? 'completed'
                : 'active';
            return `<article class="seller-dashboard-item" data-order-group="${group}"><div><h4>${escapeHTML(order.title || order.listingTitle || 'Pickup order')}</h4><p><span class="seller-order-code">${escapeHTML(order.pickupCode || '—')}</span> · <span class="status-pill" data-status="${escapeHTML(order.status)}">${escapeHTML(formatStatusLabel(order.status))}</span> · ${money(order.total || 0)}${order.storeName ? ` · ${escapeHTML(order.storeName)}` : ''}</p></div><div class="seller-order-actions">${canManageOrders ? `<button type="button" data-order-picked-up="${order.id}" ${['picked_up', 'cancelled', 'expired', 'refund_pending'].includes(order.status) ? 'disabled' : ''}>Mark picked up</button><button type="button" data-order-cancel="${order.id}" ${['picked_up', 'cancelled', 'expired', 'refund_pending'].includes(order.status) ? 'disabled' : ''}>Cancel</button>` : ''}</div></article>`;
          }).join('') : '<div class="seller-empty">No pickup orders yet.</div>'}</div>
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

    document.querySelector('#org-switcher')?.addEventListener('change', async (e) => {
      await api('/api/auth/switch-org', { organizationId: Number(e.target.value) });
      await openSeller('overview');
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
        clearVerifyRefreshTimer();
        verifyRefreshTimer = setTimeout(() => {
          verifyRefreshTimer = null;
          if (document.querySelector('#seller-verify-form')) {
            openSeller('overview');
          }
        }, 1600);
      } catch (err) {
        feedback.className = 'verify-feedback error';
        feedback.innerHTML = `<b>✕ Not Verified:</b> ${escapeHTML(err.message)}`;
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = 'Verify <span>✓</span>';
      }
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
    document.querySelector('#create-apikey-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/org/api-keys', Object.fromEntries(new FormData(e.currentTarget).entries()));
        document.querySelector('#new-apikey-reveal').innerHTML = `<div class="enterprise-secret-box"><strong>Copy your API key now (shown only once):</strong><code>${escapeHTML(res.secret)}</code></div>`;
        notify('API key generated.');
      } catch (error) { notify(error.message); }
    });
    document.querySelector('#create-webhook-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/org/webhooks', Object.fromEntries(new FormData(e.currentTarget).entries()));
        document.querySelector('#new-webhook-reveal').innerHTML = `<div class="enterprise-secret-box"><strong>Webhook HMAC signing secret (shown once):</strong><code>${escapeHTML(res.signingSecret)}</code></div>`;
        notify('Webhook registered.');
      } catch (error) { notify(error.message); }
    });
  }

  async function openSeller(activeTab = 'overview') {
    clearVerifyRefreshTimer();
    const reqId = ++sellerReqId;
    const tab = typeof activeTab === 'string' ? activeTab : 'overview';
    try {
      await ensureSellerStylesLoaded();
      const sessionData = await api('/api/auth/me');
      if (reqId !== sellerReqId) return;
      await renderSellerDashboard(sessionData, tab, reqId);
    } catch (error) {
      if (reqId !== sellerReqId) return;
      if (error.message !== 'Authentication required.') return notify(error.message);
      showSellerAuth('login');
    }
  }

  // Single delegated click listener for all Merchant Console actions (no per-render re-binding)
  drawerContent.addEventListener('click', async (event) => {
    const tabBtn = event.target.closest('.enterprise-tab');
    if (tabBtn) {
      const target = tabBtn.dataset.tab;
      drawerContent.querySelectorAll('.enterprise-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
      drawerContent.querySelectorAll('.enterprise-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== target));
      return;
    }

    if (event.target.closest('#dashboard-add-listing')) {
      if (currentSession) await openListingForm(currentSession);
      return;
    }
    if (event.target.closest('#seller-logout')) {
      clearVerifyRefreshTimer();
      try { await api('/api/auth/logout', undefined, 'POST'); currentSession = null; showSellerAuth('login'); } catch (error) { notify(error.message); }
      return;
    }
    if (event.target.closest('#scan-qr-btn')) {
      startCameraScanner(async (code) => {
        notify(`Detected QR pass: ${code}`);
        const input = document.querySelector('#verify-input');
        if (input) input.value = code;
        document.querySelector('#seller-verify-form')?.requestSubmit();
      }, notify);
      return;
    }

    const presetBtn = event.target.closest('.preset-btn');
    if (presetBtn) {
      const form = document.querySelector('#seller-form');
      const presetKey = presetBtn.dataset.preset;
      const p = Object.hasOwn(PRESETS, presetKey) ? PRESETS[presetKey] : null;
      if (form && p) {
        form.querySelector('#items').value = p.items;
        form.querySelector('#original-value').value = p.val;
        form.querySelector('#price').value = p.price;
        form.querySelector('#category').value = p.cat;
        notify('Template filled. Click "✦ Draft with AI" or publish directly!');
      }
      return;
    }

    const editToggleBtn = event.target.closest('[data-listing-edit]');
    if (editToggleBtn) {
      const form = drawerContent.querySelector(`[data-edit-form="${editToggleBtn.dataset.listingEdit}"]`);
      if (form) form.classList.toggle('hidden');
      return;
    }

    const editCancelBtn = event.target.closest('[data-listing-edit-cancel]');
    if (editCancelBtn) {
      const form = drawerContent.querySelector(`[data-edit-form="${editCancelBtn.dataset.listingEditCancel}"]`);
      if (form) form.classList.add('hidden');
      return;
    }

    const repostBtn = event.target.closest('[data-listing-repost]');
    if (repostBtn) {
      repostBtn.disabled = true;
      try {
        await api(`/api/listings/${repostBtn.dataset.listingRepost}/repost`, {}, 'POST');
        await refreshListings();
        await openSeller('overview');
        notify('Reposted bundle as a new active listing.');
      } catch (error) {
        notify(error.message);
        repostBtn.disabled = false;
      }
      return;
    }

    const listingBtn = event.target.closest('[data-listing-deactivate], [data-listing-activate]');
    if (listingBtn) {
      const id = listingBtn.dataset.listingDeactivate || listingBtn.dataset.listingActivate;
      const status = listingBtn.dataset.listingDeactivate ? 'inactive' : 'active';
      try { await api(`/api/listings/${id}`, { status }, 'PATCH'); await refreshListings(); await openSeller('overview'); } catch (error) { notify(error.message); }
      return;
    }

    const orderFilterBtn = event.target.closest('[data-order-filter]');
    if (orderFilterBtn) {
      const mode = orderFilterBtn.dataset.orderFilter;
      drawerContent.querySelectorAll('[data-order-filter]').forEach((b) => {
        const isActive = b.dataset.orderFilter === mode;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      drawerContent.querySelectorAll('#seller-orders-list [data-order-group]').forEach((row) => {
        row.classList.toggle('hidden', mode !== 'all' && row.dataset.orderGroup !== mode);
      });
      return;
    }

    const orderBtn = event.target.closest('[data-order-picked-up], [data-order-cancel]');
    if (orderBtn) {
      const id = orderBtn.dataset.orderPickedUp || orderBtn.dataset.orderCancel;
      const status = orderBtn.dataset.orderPickedUp ? 'picked_up' : 'cancelled';
      try { await api(`/api/orders/${id}/status`, { status }, 'PATCH'); await refreshListings(); await openSeller('overview'); } catch (error) { notify(error.message); }
      return;
    }

    const toggleMemberBtn = event.target.closest('[data-toggle-member]');
    if (toggleMemberBtn) {
      try { await api(`/api/org/members/${toggleMemberBtn.dataset.toggleMember}`, { status: toggleMemberBtn.dataset.nextStatus }, 'PATCH'); await openSeller('team'); } catch (error) { notify(error.message); }
      return;
    }

    const removeMemberBtn = event.target.closest('[data-remove-member]');
    if (removeMemberBtn) {
      try { await api(`/api/org/members/${removeMemberBtn.dataset.removeMember}`, undefined, 'DELETE'); await openSeller('team'); } catch (error) { notify(error.message); }
      return;
    }

    const revokeKeyBtn = event.target.closest('[data-revoke-key]');
    if (revokeKeyBtn) {
      try { await api(`/api/org/api-keys/${revokeKeyBtn.dataset.revokeKey}`, undefined, 'DELETE'); await openSeller('audit'); } catch (error) { notify(error.message); }
      return;
    }

    const viewDeliveriesBtn = event.target.closest('[data-view-deliveries]');
    if (viewDeliveriesBtn) {
      const container = document.querySelector(`#webhook-deliveries-${viewDeliveriesBtn.dataset.viewDeliveries}`);
      if (container) await renderWebhookDeliveries(viewDeliveriesBtn.dataset.viewDeliveries, container);
      return;
    }

    const retryBtn = event.target.closest('[data-retry-delivery]');
    if (retryBtn) {
      try {
        await api(`/api/org/webhooks/${retryBtn.dataset.webhookId}/deliveries/${retryBtn.dataset.retryDelivery}/retry`, undefined, 'POST');
        notify('Webhook retry sent.');
        const container = document.querySelector(`#webhook-deliveries-${retryBtn.dataset.webhookId}`);
        if (container) await renderWebhookDeliveries(retryBtn.dataset.webhookId, container);
      } catch (error) {
        notify(error.message);
      }
      return;
    }

    const deleteWebhookBtn = event.target.closest('[data-delete-webhook]');
    if (deleteWebhookBtn) {
      try { await api(`/api/org/webhooks/${deleteWebhookBtn.dataset.deleteWebhook}`, undefined, 'DELETE'); await openSeller('audit'); } catch (error) { notify(error.message); }
    }
  });

  // Single delegated submit listener for inline listing edits
  drawerContent.addEventListener('submit', async (event) => {
    const editForm = event.target.closest('[data-edit-form]');
    if (!editForm) return;
    event.preventDefault();
    const id = editForm.dataset.editForm;
    const raw = Object.fromEntries(new FormData(editForm).entries());
    const saveBtn = editForm.querySelector('button[type="submit"]');
    if (saveBtn) saveBtn.disabled = true;
    try {
      await api(`/api/listings/${id}`, {
        price: Number(raw.price),
        quantity: Number(raw.quantity),
        pickupBy: String(raw.pickupBy || '').trim()
      }, 'PATCH');
      await refreshListings();
      await openSeller('overview');
      notify('Listing updated.');
    } catch (error) {
      notify(error.message);
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  return { openSeller };
}
