// Tests the service worker and manifest in headless Chromium, against a server that
// behaves like GitHub Pages (Cache-Control: max-age=600, ETags, 304 answers). It can
// also stop answering (a poor connection) or refuse connections (offline).
//
//   node --experimental-websocket test/pwa.mjs      (Node 22+: no flag needed)
//
// Needs Chromium (CHROME=/path to use another browser).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const site = mkdtempSync(path.join(tmpdir(), 'zork-pwa-'));
const profile = mkdtempSync(path.join(tmpdir(), 'zork-pwa-profile-'));
cpSync(path.join(ROOT, 'web'), site, { recursive: true });

// One "deploy": the page and the interpreter both carry a build marker.
function deploy(build, swVersion = 'test1') {
  const page = readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8')
    .replace('<title>', `<meta name="build" content="${build}">\n<title>`);
  writeFileSync(path.join(site, 'index.html'), page);
  writeFileSync(path.join(site, 'zmachine.js'), readFileSync(path.join(ROOT, 'web', 'zmachine.js'), 'utf8') + `\nwindow.__zmBuild = '${build}';\n`);
  writeFileSync(path.join(site, 'sw.js'), readFileSync(path.join(ROOT, 'web', 'sw.js'), 'utf8').replace('@@VERSION@@', swVersion));
}

// --- the server ---------------------------------------------------------------------
let mode = 'normal';           // 'normal' | 'silent' (never answers) | 'down' (refuses)
let counts = {};               // "200 /zmachine.js" -> n
const types = { html: 'text/html', js: 'text/javascript', json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', txt: 'text/plain', z3: 'application/octet-stream' };
// Requests held while 'silent' are answered when the connection recovers, as on a
// real poor connection (left open, they'd use up the browser's connections).
const held = [];
function setMode(m) {
  mode = m;
  if (m !== 'silent') while (held.length) { const [req, res] = held.shift(); m === 'down' ? req.socket.destroy() : answer(req, res); }
}
const server = http.createServer((req, res) => {
  if (mode === 'down') return req.socket.destroy();
  if (mode === 'silent') return held.push([req, res]);
  answer(req, res);
});
function answer(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  let body;
  try { body = readFileSync(path.join(site, p)); } catch { res.writeHead(404); counts['404 ' + p] = (counts['404 ' + p] || 0) + 1; return res.end('not found'); }
  const etag = '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"';
  const headers = { 'Cache-Control': 'max-age=600', ETag: etag, 'Content-Type': types[p.split('.').pop()] || 'application/octet-stream' };
  const status = req.headers['if-none-match'] === etag ? 304 : 200;
  counts[`${status} ${p}`] = (counts[`${status} ${p}`] || 0) + 1;
  res.writeHead(status, headers);
  res.end(status === 304 ? undefined : body);
}
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// --- the browser --------------------------------------------------------------------
const chrome = spawn(process.env.CHROME || 'chromium', ['--headless=new', '--no-sandbox', '--mute-audio', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let err = '';
  chrome.stderr.on('data', (d) => { err += d; const m = err.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
  chrome.on('exit', () => reject(new Error('Chromium exited: ' + err)));
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const call = (method, params = {}, sessionId) => new Promise((resolve) => {
  const id = ++nextId; pending.set(id, resolve);
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
async function tab(url = 'about:blank') {
  const { result: { targetId } } = await call('Target.createTarget', { url });
  const { result: { sessionId } } = await call('Target.attachToTarget', { targetId, flatten: true });
  const t = {
    targetId,
    send: (m, p) => call(m, p, sessionId),
    // Evaluate with a time limit: a broken worker must fail the test, not hang it.
    ev: async (expr, ms = 8000) => {
      const r = await Promise.race([t.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }), sleep(ms).then(() => null)]);
      return r?.result?.result?.value;
    },
    // Navigate without waiting on the command; then wait for a fresh page to be ready.
    go: async (url, ms = 15000) => {
      await t.ev('window.__before = true');
      const start = Date.now();
      t.send('Page.navigate', { url });
      return t.ready(start, ms);
    },
    reload: async (ms = 15000) => {
      await t.ev('window.__before = true');
      const start = Date.now();
      t.send('Page.reload', {});
      return t.ready(start, ms);
    },
    ready: async (start, ms) => {
      for (const end = start + ms; Date.now() < end; await sleep(100)) {
        const s = await t.ev(`!window.__before && document.getElementById('sLoc')?.textContent === 'West of House' && (document.querySelector('meta[name=build]')?.content || '') + '/' + (window.__zmBuild || '')`, 1000);
        if (s) return { builds: s, ms: Date.now() - start };
      }
      return { builds: null, ms: Date.now() - start };
    },
  };
  await t.send('Page.enable'); await t.send('Runtime.enable');
  return t;
}

let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

try {
  deploy('v1');
  const a = await tab();
  let r = await a.go(ORIGIN + '/');
  check('first visit opens the game', r.builds === 'v1/v1', r.builds);
  for (let i = 0; i < 50 && !(await a.ev('!!navigator.serviceWorker.controller')); i++) await sleep(200);
  check('the worker controls the page', await a.ev('!!navigator.serviceWorker.controller'));
  const keys = await a.ev("caches.keys().then(async (k) => { const c = await caches.open(k.find((x) => x.startsWith('zork-app-'))); return (await c.keys()).length; })");
  check('the app shell is precached', keys === 11, `${keys} files`);

  const manifest = await a.send('Page.getAppManifest');
  check('manifest parses without errors', manifest.result && !manifest.result.errors.length, JSON.stringify(manifest.result?.errors));
  const inst = await a.send('Page.getInstallabilityErrors');
  check('Chrome would offer install', inst.result && !inst.result.installabilityErrors.length, JSON.stringify(inst.result?.installabilityErrors));

  // A deploy within GitHub Pages' 10 minutes, seen each way a user loads.
  const ways = [['navigating in the same tab', (b) => a.go(ORIGIN + '/')], ['a reload', () => a.reload()], ['a new tab', async () => { const t = await tab(); return t.go(ORIGIN + '/'); }]];
  let n = 1;
  for (const [how, load] of ways) {
    n++; deploy('v' + n); counts = {};
    r = await load();
    check(`deploy shows at once via ${how}: new page and new interpreter`, r.builds === `v${n}/v${n}`, r.builds);
    if (how === 'a reload') check('unchanged files are checked with the server (304), not downloaded again', counts['304 /zork1.z3'] === 1 && !counts['200 /zork1.z3'], JSON.stringify(counts));
  }

  // Offline: the server refuses connections.
  setMode('down');
  const b = await tab();
  r = await b.go(ORIGIN + '/?offline=1');
  check('offline: opens from the cache, at once, all one version', r.builds === `v${n}/v${n}` && r.ms < 2500, `${r.builds}, ${r.ms} ms`);

  // A poor connection: the server takes connections and never answers.
  setMode('silent');
  const c = await tab();
  r = await c.go(ORIGIN + '/?slow=1', 20000);
  check('poor connection: opens from the cache after one wait', r.builds === `v${n}/v${n}` && r.ms < 5000, `${r.builds}, ${r.ms} ms`);

  // Back on a good connection, still within slow mode: a new deploy shows at once.
  setMode('normal'); await sleep(500); n++; deploy('v' + n);
  r = await c.go(ORIGIN + '/?back=1');
  check('good connection again: a new deploy loads, page and interpreter', r.builds === `v${n}/v${n}`, `${r.builds}, ${r.ms} ms`);

  // A deploy that changes the worker's version: the new one replaces the old cache.
  n++; deploy('v' + n, 'test2');
  await c.ev("navigator.serviceWorker.getRegistration().then((r) => r.update())");
  let cacheNames;
  for (let i = 0; i < 50; i++) { cacheNames = await c.ev("caches.keys().then((k) => k.filter((x) => x.startsWith('zork-app-')).join(','))"); if (cacheNames === 'zork-app-test2') break; await sleep(200); }
  check('a new worker version replaces the old cache', cacheNames === 'zork-app-test2', cacheNames);
  setMode('down');
  const d = await tab();
  r = await d.go(ORIGIN + '/?offline2=1');
  check('offline after the update: the new version, all one version', r.builds === `v${n}/v${n}`, `${r.builds}, ${r.ms} ms`);
} finally {
  chrome.kill(); server.close();
  await sleep(300);
  rmSync(site, { recursive: true, force: true }); rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
