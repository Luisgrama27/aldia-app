// Service worker de Al Día: guarda solo archivos propios de la app para poder abrirla sin conexión.
// No guarda respuestas de otros sitios (Firebase, Open Food Facts, EmailJS...) ni datos de cuentas.
const CACHE_NAME = 'aldia-v4';
const urlsToCache = [
  '/',
  '/index.html',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(urlsToCache))
  );
  self.skipWaiting();
});

// Al activarse, borra las cachés anteriores (que podían contener respuestas de otros sitios)
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Solo contenido de la propia app; lo demás pasa directo a la red
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/__/') || url.pathname.startsWith('/api/')) return;
  // El motor de lectura de fechas (/ocr/) es pesado: se sirve desde la red y la caché del navegador, no del service worker
  if (url.pathname.startsWith('/ocr/')) return;
  // Las listas compartidas (?c=...) nunca se guardan
  if (url.searchParams.has('c')) return;

  event.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req).then(r => r || caches.match('/')))
  );
});

// Avisos (notificaciones push): el servidor envía el título y el texto en "data"
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = {}; }
  const n = d.notification || {};
  const data = d.data || {};
  const title = n.title || data.title || 'Al Día';
  const body = n.body || data.body || 'Tienes productos por revisar.';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: 'aldia-diario',
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const destino = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(lista => {
      for (const c of lista) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow(destino);
    })
  );
});