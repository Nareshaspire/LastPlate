const CACHE_NAME = 'lastplate-cache-v23';
const API_CACHE_NAME = 'lastplate-api-v1';
const CACHEABLE_PUBLIC_API_PATHS = new Set(['/api/listings', '/api/config']);
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/privacy.html',
  '/terms.html',
  '/flyer.html',
  '/flyer.css',
  '/flyer.js',
  '/docs.css',
  '/styles.css',
  '/seller-dashboard.css',
  '/app.js',
  '/js/utils.js',
  '/js/effects.js',
  '/js/qr.js',
  '/js/storage.js',
  '/js/scanner.js',
  '/js/seller-console.js',
  '/js/lazy-assets.js',
  '/manifest.json',
  '/favicon.png',
  '/favicon-32.png',
  '/images/icon-192.png',
  '/images/icon-512.png',
  '/images/icon-maskable-512.png',
  '/images/logo.webp',
  '/images/logo-horizontal.webp',
  '/images/logo-icon-96.webp',
  '/images/logo.png',
  '/images/logo-horizontal.png',
  '/images/logo-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('Pre-cache warning (some assets optional):', err);
      });
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== API_CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only intercept same-origin GET requests; let cross-origin images, fonts, scripts, and map tiles
  // load directly under their own CSP directives (img-src, style-src, script-src) instead of connect-src.
  if (request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  // Public read-only API endpoints use network-first with offline cache fallback;
  // private/authenticated endpoints remain strictly network-only.
  if (url.pathname.startsWith('/api/')) {
    if (CACHEABLE_PUBLIC_API_PATHS.has(url.pathname)) {
      event.respondWith(
        fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
              const responseToCache = networkResponse.clone();
              caches.open(API_CACHE_NAME).then((cache) => {
                cache.put(request, responseToCache);
              });
            }
            return networkResponse;
          })
          .catch(() => {
            return caches.open(API_CACHE_NAME).then((cache) => cache.match(request)).then(async (cachedResponse) => {
              if (!cachedResponse) {
                return new Response(JSON.stringify({ error: 'You are currently offline. Local passes remain accessible.' }), {
                  headers: { 'content-type': 'application/json' },
                  status: 503
                });
              }
              const headers = new Headers(cachedResponse.headers);
              headers.set('X-LastPlate-Offline', '1');
              const body = await cachedResponse.blob();
              return new Response(body, {
                status: cachedResponse.status,
                statusText: cachedResponse.statusText,
                headers
              });
            });
          })
      );
      return;
    }

    event.respondWith(
      fetch(request).catch(() => {
        return new Response(JSON.stringify({ error: 'You are currently offline. Local passes remain accessible.' }), {
          headers: { 'content-type': 'application/json' },
          status: 503
        });
      })
    );
    return;
  }

  // Stale-while-revalidate for static shell assets
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseToCache);
          });
        }
        return networkResponse;
      }).catch(() => cachedResponse || Response.error());

      return cachedResponse || fetchPromise;
    })
  );
});

