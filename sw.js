// Service worker: installable, works offline, always the latest version on a good
// connection, and opens within about NETWORK_TIMEOUT on a poor one.

// deploy.sh stamps VERSION with a hash of the site's files, so each deploy that
// changes anything installs a fresh cache and drops the old one.
const VERSION = '599777541507';
const CACHE = `zork-app-${VERSION}`;
const FONTS = 'zork-fonts';
// How long a request waits for the network before using the cached copy. The
// download carries on, so the next visit gets it.
const NETWORK_TIMEOUT = 3000;
// After a request times out, everything but pages comes straight from the cache for
// this long: the connection is poor, and each round of requests (the page, then the
// files it loads) would otherwise wait in turn.
const SLOW_MODE = 30000;
// The page to open for any navigation that has no cached copy of its own
const FALLBACK_PAGE = './index.html';
// Everything the app needs to start offline
const APP_SHELL = [
  './', './index.html', './zmachine.js', './zork1.z3', './manifest.webmanifest', './LICENSE-zork1.txt',
  './icon.svg', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png',
];

// Until when to skip the network wait (see SLOW_MODE). The browser may stop an idle
// worker, which resets this: it just starts trying the network again.
let slowUntil = 0;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Straight from the server ('reload'), not the browser's HTTP cache, which could
    // still hold the previous deploy's files (GitHub Pages lets it keep them for 10
    // minutes). Any missing file fails the install: keep the list right.
    await cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting(); // take over from an older version without waiting for tabs to close
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('zork-app-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim(); // control pages already open
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    event.respondWith(respond(event).then(checkEachTime));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(font(event));
  }
  // Anything else goes to the browser as usual.
});

// Every response goes to the page marked 'no-cache'. Otherwise the browser keeps the
// server's max-age and, within a tab, reuses its in-memory copy of a script without
// asking this worker: after a deploy, a reload would run the new page with the old
// zmachine.js. (Not redirects: they can't be rebuilt, and the browser follows them.)
function checkEachTime(response) {
  if (response.type === 'opaqueredirect' || response.status !== 200) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-cache');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function respond(event) {
  const { request } = event;
  const page = request.mode === 'navigate';
  // Pages are saved without their query string: one copy each, always the latest.
  const key = page ? request.url.split('?')[0] : request;
  const cache = await caches.open(CACHE);
  // Always ask the network, and save what comes back for next time, even after the
  // cached copy has been used. 'no-cache' makes the browser check with the server
  // rather than reuse its own copy for GitHub Pages' 10 minutes; an unchanged file
  // costs only a "not modified" answer.
  const network = fetch(request, { cache: 'no-cache' }).then((response) => {
    if (response.status === 200) event.waitUntil(cache.put(key, response.clone()));
    return response;
  });
  event.waitUntil(network.catch(() => {}));
  const cached = (await cache.match(key)) || (page ? await cache.match(FALLBACK_PAGE) : undefined);
  if (!cached) return network; // nothing to fall back to: first visit, or a new file

  // While the connection is poor, everything but pages comes from the cache. Pages
  // always try the network: they decide whether it's poor, so a page and the files
  // it loads come from the same version.
  if (!page && Date.now() < slowUntil) return cached;

  // Network first; the cached copy when offline, or after NETWORK_TIMEOUT.
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => { slowUntil = Date.now() + SLOW_MODE; resolve(cached); }, NETWORK_TIMEOUT);
  });
  const answer = network.then((response) => {
    if (page) slowUntil = 0; // a page in time: the connection is fine again
    return response;
  }, () => cached); // offline: fails at once, no wait
  return Promise.race([answer.finally(() => clearTimeout(timer)), late]);
}

// Web fonts: the cached copy at once, refreshed in the background. A stale font
// never breaks anything, and offline the page keeps its typefaces.
async function font(event) {
  const cache = await caches.open(FONTS);
  const hit = await cache.match(event.request);
  const network = fetch(event.request).then((r) => {
    if (r.ok || r.type === 'opaque') event.waitUntil(cache.put(event.request, r.clone()));
    return r;
  });
  event.waitUntil(network.catch(() => {}));
  return hit || network;
}
