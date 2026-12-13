const CACHE = '7star-pwa-v3-harbor';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(['/icon-192.png', '/icon-512.png']))
      .catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('7star-pwa-') && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/v1/')) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put(event.request, clone))
            .catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    type: 'alert',
    title: '7Star Hospitality OS',
    body: 'New live operations alert.',
    tag: '7star-os-alert',
    url: '/os/',
    requireInteraction: false,
    vibrate: [200, 80, 200],
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = text;
      } catch {}
    }
  }

  const title = String(payload.title || '7Star Hospitality OS').slice(0, 120);
  const options = {
    body: String(payload.body || '').slice(0, 260),
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: String(payload.tag || '7star-os-alert').slice(0, 80),
    renotify: true,
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: Array.isArray(payload.vibrate) ? payload.vibrate : [200, 80, 200],
    data: {
      url: typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/os/',
      type: payload.type || 'alert',
      station: payload.station || '',
      phone: payload.phone || '',
      orderRef: payload.orderRef || '',
      receivedAt: new Date().toISOString(),
    },
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            try {
              client.postMessage({ type: 'PUSH_RECEIVED', payload });
            } catch {}
          }
        })
        .catch(() => {}),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification?.data?.url || '/os/';
  let targetUrl;
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    targetUrl = parsed.origin === self.location.origin ? parsed.href : new URL('/os/', self.location.origin).href;
  } catch {
    targetUrl = new URL('/os/', self.location.origin).href;
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin + '/os')) {
            return client.focus().then((focused) => {
              try {
                (focused || client).postMessage({
                  type: 'NAVIGATE_PUSH',
                  url: targetUrl,
                  payload: event.notification?.data || {},
                });
              } catch {}
              return focused || client;
            });
          }
        }
        return self.clients.openWindow(targetUrl);
      })
  );
});
