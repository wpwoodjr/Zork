// Service worker: makes the player work offline once it has loaded once.
// deploy.sh stamps VERSION with a hash of the site's files, so each deploy
// installs a fresh cache and drops the old one.
const VERSION = '@@VERSION@@';
const CACHE = `zork-app-${VERSION}`;
const FONTS = 'zork-fonts';
const FILES = [
  './', 'index.html', 'zmachine.js', 'zork1.z3', 'manifest.webmanifest', 'LICENSE-zork1.txt',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('zork-app-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The app's own files: fresh from the network when online, so a new deploy
  // shows up on the next launch; the cache when offline or the network stalls.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const net = fetch(req).then((r) => { if (r.ok) cache.put(req, r.clone()); return r; });
      const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
      try {
        const r = await Promise.race([net, timeout]);
        if (r) return r;
      } catch {}
      return (await cache.match(req, { ignoreSearch: true })) || net;
    })());
    return;
  }

  // Web fonts: serve the cached copy, refresh it in the background.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONTS).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((r) => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});
