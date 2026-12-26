/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.skipWaiting();
clientsClaim();

// Precache built app shell & static assets injected by vite-plugin-pwa
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Serve cached index.html on navigation requests (enables full offline reload)
try {
  const navHandler = createHandlerBoundToURL('/index.html');
  registerRoute(
    new NavigationRoute(navHandler, {
      denylist: [/^\/api\//, /^\/ws/],
    })
  );
} catch {
  // In Vite dev mode __WB_MANIFEST may not include /index.html; runtime NetworkFirst handles it
  registerRoute(
    ({ request }) => request.mode === 'navigate',
    new NetworkFirst({
      cacheName: 'krikbuzz-pages',
      networkTimeoutSeconds: 3,
    })
  );
}

// Runtime Network-First caching for GET /api/matches* (scorecard, balls, leaderboard)
registerRoute(
  ({ request, url }) =>
    request.method === 'GET' && url.pathname.startsWith('/api/matches'),
  new NetworkFirst({
    cacheName: 'krikbuzz-api-matches',
    networkTimeoutSeconds: 3,
  })
);

// Bonus 1: Web Push Wicket Notification listener
self.addEventListener('push', (event: PushEvent) => {
  let payload: {
    title?: string;
    body?: string;
    tag?: string;
    url?: string;
  } = {};

  if (event.data) {
    try {
      payload = event.data.json() as typeof payload;
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'WICKET! Krikbuzz Live';
  const body = payload.body || 'A wicket just fell in the live match!';
  const tag = payload.tag || 'krikbuzz-wicket';
  const url = payload.url || '/';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      data: { url },
    })
  );
});

// Focus existing Krikbuzz Live tab or open match URL when notification is clicked
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/') || '/';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if ('focus' in client) {
            client.postMessage({ type: 'NOTIFICATION_CLICK', url: targetUrl });
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
