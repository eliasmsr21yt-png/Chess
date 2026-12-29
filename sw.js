// Service Worker: immer zuerst die neueste Version; antwortet der Server nicht in 3 s, startet die gespeicherte
const C = 'gameengine-v5', A = ['./', 'index.html', 'schach.html', 'config.js', 'ava.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(A.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/socket.io/') || u.pathname.endsWith('/version')) return;
  const net = fetch(e.request).then(r => { if (r.status >= 500) throw new Error('Server'); if (r.ok) { const c = r.clone(); caches.open(C).then(x => x.put(e.request, c)); } return r; });
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  e.waitUntil(net.catch(() => {}));
  e.respondWith(Promise.race([net, new Promise(ok => setTimeout(ok, 3000))]).then(r => r || saved().then(c => c || net))
    .catch(() => saved().then(r => r || caches.match('index.html'))));
});
