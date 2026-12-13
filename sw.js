// Network first so updates arrive; cached copy when offline. API calls are never cached.
const CACHE = 'khanchat-v23';
const FILES = ['./', 'index.html', 'sandbox.html', 'styles.css?v=23', 'manifest.webmanifest', 'js/app.js?v=23', 'js/db.js?v=23', 'js/providers.js?v=23', 'js/usage.js?v=23', 'js/markdown.js', 'js/tools.js', 'js/packages.js', 'js/dialogs.js', 'js/files.js', 'icons/logo.png', 'icons/icon-192.png', 'icons/icon-512.png', 'js/editor/index.js', 'js/editor/ai.js', 'js/editor/dom.js', 'js/editor/fs.js', 'js/editor/host.js', 'js/editor/explorer.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('khanchat-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
