export const escapeHTML = (value = '') => String(value).replace(
  /[&<>"']/g,
  (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
);

const moneyFormatters = new Map();

const MAX_FORMATTERS = 16;

export function formatMoney(amount, currency = 'USD') {
  const code = String(currency || 'USD').toUpperCase();
  let formatter = moneyFormatters.get(code);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-CA', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: 0
    });
    if (moneyFormatters.size >= MAX_FORMATTERS) {
      moneyFormatters.delete(moneyFormatters.keys().next().value);
    }
    moneyFormatters.set(code, formatter);
  }
  return formatter.format(Number(amount || 0));
}

export function makeIdempotencyKey(prefix = 'req') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getOrCreateClientId() {
  try {
    let id = localStorage.getItem('lastplate_client_id');
    if (id && /^[a-zA-Z0-9_-]{12,128}$/.test(id)) return id;
    id = makeIdempotencyKey('lp_client');
    localStorage.setItem('lastplate_client_id', id);
    return id;
  } catch {
    return makeIdempotencyKey('lp_client');
  }
}

export async function api(path, body, method = body ? 'POST' : 'GET', extraHeaders = {}, { timeoutMs = 12000, signal: externalSignal = null } = {}) {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const options = { method, signal: controller.signal };
  const headers = {
    'X-Client-Id': getOrCreateClientId(),
    ...extraHeaders
  };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  options.headers = headers;

  let response;
  let data;
  try {
    response = await fetch(path, options);

    const isOfflineCache = response.headers.get('X-LastPlate-Offline') === '1';
    if (typeof window !== 'undefined') {
      if (isOfflineCache) {
        window.dispatchEvent(new CustomEvent('lastplate:offline', { detail: { offline: true, cached: true, path } }));
      } else if (response.ok && (path === '/api/listings' || path === '/api/config')) {
        window.dispatchEvent(new CustomEvent('lastplate:offline', { detail: { offline: false, cached: false, path } }));
      }
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (!response.ok) {
        throw new Error(`Request failed (${response.status}). Please try again.`);
      }
      throw new Error('Unexpected response format from server.');
    }

    data = await response.json();
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (externalSignal?.aborted) {
        const abortErr = new Error('Request cancelled.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      throw new Error('Request timed out. Please check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  if (!response.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

export function haversineKm(startLat, startLng, endLat, endLng) {
  const toRad = (value) => (value * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const deltaLat = toRad(endLat - startLat);
  const deltaLng = toRad(endLng - startLng);
  const lat1 = toRad(startLat);
  const lat2 = toRad(endLat);
  const a = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistanceText(km) {
  if (!Number.isFinite(km)) return 'Distance unavailable';
  if (km < 1) return `${Math.round(km * 1000)} m away`;
  if (km < 10) return `${km.toFixed(1)} km away`;
  return `${km.toFixed(0)} km away`;
}

export const postalCodeLookup = {
  M5V: { lat: 43.6407, lng: -79.3886, label: 'Toronto (M5V)' },
  M5R: { lat: 43.6704, lng: -79.3924, label: 'Toronto (M5R)' },
  M5T: { lat: 43.6506, lng: -79.3965, label: 'Toronto (M5T)' },
  M5S: { lat: 43.6629, lng: -79.3983, label: 'Toronto (M5S)' },
  M5B: { lat: 43.6572, lng: -79.3791, label: 'Toronto (M5B)' },
  M6G: { lat: 43.6652, lng: -79.4291, label: 'Toronto (M6G)' },
  M4Y: { lat: 43.6625, lng: -79.3839, label: 'Toronto (M4Y)' },
  M4B: { lat: 43.7086, lng: -79.3120, label: 'Toronto (M4B)' },
  M5A: { lat: 43.6509, lng: -79.3841, label: 'Toronto (M5A)' },
  M5C: { lat: 43.6527, lng: -79.3750, label: 'Toronto (M5C)' },
  M5E: { lat: 43.6463, lng: -79.3730, label: 'Toronto (M5E)' },
  M5H: { lat: 43.6498, lng: -79.3829, label: 'Toronto (M5H)' },
  M5J: { lat: 43.6413, lng: -79.3894, label: 'Toronto (M5J)' }
};

export function normalizePostalCode(value) {
  const cleaned = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned) return null;
  if (/^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(cleaned)) return cleaned;
  return null;
}

export function resolvePostalCodeLocation(input) {
  const cleaned = normalizePostalCode(input);
  if (!cleaned) return null;
  const prefix = cleaned.slice(0, 3);
  const anchor = Object.hasOwn(postalCodeLookup, prefix) ? postalCodeLookup[prefix] : {
    lat: 43.6532 + ((prefix.charCodeAt(0) - 65) / 18) * 0.14,
    lng: -79.3832 + (((prefix.charCodeAt(1) % 5) - 2) * 0.12),
    label: `Toronto (${prefix})`
  };
  return { ...anchor, label: anchor.label || `Toronto (${prefix})`, source: 'postal-code' };
}

export function parsePickupMinutes(pickupBy) {
  if (!pickupBy) return null;
  const match = String(pickupBy).match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const meridian = match[3] ? match[3].toLowerCase() : null;
  if (meridian === 'pm' && hours < 12) hours += 12;
  if (meridian === 'am' && hours === 12) hours = 0;

  const now = new Date();
  const target = new Date();
  target.setHours(hours, minutes, 0, 0);
  let diffMinutes = Math.round((target - now) / 60000);
  if (diffMinutes < -120) target.setDate(target.getDate() + 1);
  return Math.round((target - now) / 60000);
}

export function formatCountdown(pickupBy) {
  const raw = String(pickupBy || '');
  const diff = parsePickupMinutes(raw);
  if (diff === null) return { text: `⏱ ${raw}`, closingSoon: false };
  if (diff <= 0) return { text: '⚡ Ending now', closingSoon: true };
  if (diff < 60) return { text: `⚡ ${diff}m left`, closingSoon: true };
  const hours = Math.floor(diff / 60);
  const mins = diff % 60;
  return { text: `⏱ ${hours}h ${mins > 0 ? `${mins}m` : ''} left`, closingSoon: false };
}

export function getCountdownBadge(pickupBy) {
  const safePickup = escapeHTML(pickupBy || '');
  const { text, closingSoon } = formatCountdown(pickupBy);
  return `<span class="countdown-badge${closingSoon ? ' closing-soon' : ''}" data-pickup-by="${safePickup}">${escapeHTML(text)}</span>`;
}
