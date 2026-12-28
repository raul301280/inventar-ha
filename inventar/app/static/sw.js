// Offline: app shell is cached; photos/thumbnails are cached as they are seen; API is network-first.
const V = 'inv-v27';
const SHELL = ['./', 'index.html', 'app.js', 'print.js', 'holo.js', 'style.css', 'holo.css', 'manifest.json', 'icon.svg', 'vendor/qrcode.js', 'vendor/niimbot.js',
  ...['latin', 'latin-ext'].flatMap(r => [400, 600, 700].map(w => `vendor/fonts/chakra-petch-${r}-${w}-normal.woff2`))];   // 1.6.0: Jarvis' letters, offline too

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== 'inv-thumbs').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.pathname.includes('/photos/') && u.pathname.endsWith('_t.jpg')) {
    // thumbnails: cache-first, kept for offline search
    e.respondWith(caches.open('inv-thumbs').then(async c => (await c.match(e.request)) || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; })));
    return;
  }
  if (u.pathname.includes('/api/') || u.pathname.includes('/photos/')) return; // network only (app keeps its own copy)
  if (u.pathname.endsWith('/tipar')) return;   // 1.5.18: the pages to print, made for each print: not kept
  e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(V).then(c => c.put(e.request, r.clone())); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('./'))));
});
