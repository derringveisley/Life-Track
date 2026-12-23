// Offline support: keep a copy of the app's files; never touch Google requests.
// Online: load fresh files first (quick timeout), fall back to the saved copy. Offline: saved copy.
// Only complete, successful downloads are ever saved, so a half-published update can't break the app.
const CACHE = 'goals-v30';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/core.js', 'js/dates.js', 'js/store.js', 'js/sync.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

async function good(res) {
  if (!res || !res.ok || res.type === 'opaqueredirect') return false;
  const len = (await res.clone().arrayBuffer()).byteLength;
  return len > 0;
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const got = await Promise.all(SHELL.map(async u => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!(await good(res))) throw new Error('bad download: ' + u);   // keep the old version instead
      return [u, res];
    }));
    await Promise.all(got.map(([u, res]) => cache.put(u, res)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise(r => setTimeout(() => r(null), ms));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(e.request, { cache: 'no-cache' }).then(async res => {
      if (await good(res)) { await cache.put(e.request, res.clone()); return res; }
      return null;
    }).catch(() => null);
    const fresh = await Promise.race([net, timeout(2500)]);
    if (fresh) return fresh;
    const cached = await cache.match(e.request, { ignoreSearch: true })
      || (e.request.mode === 'navigate' ? await cache.match('index.html') || await cache.match('./') : null);
    if (cached) return cached;
    return (await net) || Response.error();
  })());
});
