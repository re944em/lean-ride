// Offline support: the app itself is cached on install; map tiles are cached as you see them.
const VERSION = 'lean-v0.7.0';
const APP = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/main.js', 'js/fusion.js', 'js/sensors.js', 'js/db.js', 'js/analysis.js', 'js/charts.js', 'js/rideview.js', 'js/share.js', 'js/sim.js', 'js/map.js', 'js/road395.js',
  'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css', 'vendor/maplibre/mapbox-gl-rtl-text.js',
  'fonts/barlow-condensed-latin-500-normal.woff2', 'fonts/barlow-condensed-latin-600-normal.woff2', 'fonts/barlow-condensed-latin-700-normal.woff2', 'fonts/barlow-condensed-latin-800-normal.woff2', 'fonts/barlow-condensed-latin-700-italic.woff2', 'fonts/barlow-condensed-latin-800-italic.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
const TILES = 'lean-tiles';
const MAX_TILES = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== TILES).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname === 'tiles.openfreemap.org') {
    // tiles, fonts, sprites never change at a given URL: cache first.
    // style and tile index JSON do change: network first, cache when offline.
    const immutable = /\.(pbf|png|webp|jpg|mvt)$/.test(url.pathname);
    e.respondWith(caches.open(TILES).then(async (c) => {
      const hit = await c.match(e.request);
      if (immutable && hit) return hit;
      try {
        const r = await fetch(e.request);
        if (r.ok) { c.put(e.request, r.clone()); if (immutable) trim(c); }
        return r;
      } catch { return hit || new Response('', { status: 504 }); }
    }));
    return;
  }
  if (url.origin === location.origin) {
    // app files: network first (so updates arrive), cache when offline
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 3500);
    e.respondWith(fetch(e.request, { signal: ctl.signal, cache: 'no-cache' }).then((r) => {
      clearTimeout(tm);
      if (r.ok) { const cl = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, cl)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
  }
});
let trimming = false;
async function trim(c) {
  if (trimming) return; trimming = true;
  try { const ks = await c.keys(); for (let i = 0; i < ks.length - MAX_TILES; i++) await c.delete(ks[i]); } finally { trimming = false; }
}
