/*
 * Offline cache for the heavy, rarely-changing assets.
 *  - photographs and planet textures (/images/, /textures/): cache-first — once downloaded they are
 *    served from disk, so zooming in never waits for the network and later visits load instantly;
 *  - catalogue data (/data/): stale-while-revalidate — served from disk at once, refreshed in the
 *    background so rebuilt data still arrives on the next visit.
 * Application code is never cached here (the dev server / build handles that).
 */
const CACHE = 'universe-assets-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p.startsWith('/images/') || p.startsWith('/textures/')) e.respondWith(cacheFirst(req));
  else if (p.startsWith('/data/')) e.respondWith(staleWhileRevalidate(req, e));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.status === 200) cache.put(req, res.clone());
  return res;
}

async function staleWhileRevalidate(req, e) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  const update = fetch(req).then((res) => {
    if (res.ok && res.status === 200) cache.put(req, res.clone());
    return res;
  }).catch(() => hit);
  if (hit) { e.waitUntil(update); return hit; }
  return update;
}
