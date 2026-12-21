/* v30: keeps the game files on the device after the first visit, so the next visit opens almost at once.
   - models and libraries are served from the device cache first and refreshed in the background
   - the page itself and /src/ code always try the network first, so a new upload shows at once
   When you replace model files with new ones, change CACHE_VERSION below to clear the old copies. */
const CACHE_VERSION = 'gta-load-v30';
const CACHE = CACHE_VERSION + '-models';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
});

function store(req, res) {
  if (res && res.status === 200 && (res.type === 'basic' || res.type === 'default')) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  // big static files: cache first, and refresh the cached copy in the background
  if (path.startsWith('/models/') || path.startsWith('/libs/')) {
    const netP = fetch(req).then((res) => store(req, res));
    event.waitUntil(netP.catch(() => {}));
    event.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      try { return await netP; } catch (e) { return Response.error(); }
    })());
    return;
  }

  // page and game code: network first, saved copy only when offline
  if (req.mode === 'navigate' || path.startsWith('/src/') || path === '/' || path.endsWith('.html')) {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        store(req, res);
        return res;
      } catch (e) {
        const hit = await caches.match(req);
        return hit || Response.error();
      }
    })());
  }
});
