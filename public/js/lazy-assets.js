const loadedStyles = new Map();
const loadedScripts = new Map();

export function loadStylesheet(href, integrity) {
  if (loadedStyles.has(href)) return loadedStyles.get(href);
  const promise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`link[rel="stylesheet"][href="${href}"]`);
    if (existing) return resolve();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    if (integrity) {
      link.integrity = integrity;
      link.crossOrigin = 'anonymous';
    }
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      loadedStyles.delete(href);
      reject(new Error(`Failed to load stylesheet: ${href}`));
    };
    document.head.append(link);
  });
  loadedStyles.set(href, promise);
  return promise;
}

export function loadScript(src, integrity) {
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const promise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) return resolve();
    const script = document.createElement('script');
    script.src = src;
    script.defer = true;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = 'anonymous';
    }
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loadedScripts.delete(src);
      reject(new Error(`Failed to load script: ${src}`));
    };
    document.head.append(script);
  });
  loadedScripts.set(src, promise);
  return promise;
}

export async function ensureLeafletLoaded() {
  if (typeof window.L !== 'undefined') return window.L;
  await Promise.all([
    loadStylesheet(
      'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
      'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='
    ),
    loadScript(
      'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
      'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='
    )
  ]);
  return window.L;
}

export function ensureSellerStylesLoaded() {
  return loadStylesheet('/seller-dashboard.css');
}
