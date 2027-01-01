/* FlowTodo service worker: lets the web app open without a connection and shows Web Push
 * notifications.
 *
 * - Pages (navigations): network first, falling back to the last cached copy; the most
 *   recent page is also kept as a generic shell so any route opens offline (the router runs
 *   on the client).
 * - /_expo/** and /assets/** have content-hashed names, so they are cached forever once seen.
 * - Everything else (Supabase API, other origins, non-GET) is never touched.
 * Cached responses keep their headers, including the COOP/COEP ones the local database needs.
 */
const VERSION = 'v1';
const PAGES = `flowtodo-pages-${VERSION}`;
const ASSETS = `flowtodo-assets-${VERSION}`;
const SHELL_KEY = '/__shell';
/** With a cached copy at hand, a hanging network (dead Wi-Fi) must not delay the page. */
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('flowtodo-') && key !== PAGES && key !== ASSETS) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(pageResponse(request));
  } else if (url.pathname.startsWith('/_expo/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(assetResponse(request));
  }
});

// Web Push. Every push must end in a visible notification: Safari revokes the subscription of
// a worker that receives pushes silently.
self.addEventListener('push', (event) => {
  event.waitUntil(showPush(event));
});

// This file cannot import shared/lib/strings.ts; serviceWorker-test.ts keeps them identical.
const PUSH_FALLBACK = { title: 'FlowTodo', body: 'You have a new notification.' };
/** Shared with the page's own "session finished" notification, so one replaces the other. */
const PUSH_TAG = 'pomodoro-end';

function readPush(event) {
  try {
    const data = event.data && event.data.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

const text = (value, fallback) => (typeof value === 'string' && value ? value : fallback);

async function showPush(event) {
  const data = readPush(event);
  let inFront = false;
  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    inFront = windows.some((client) => client.focused && client.visibilityState === 'visible');
  } catch {
    // Still show the notification.
  }
  await self.registration.showNotification(text(data.title, PUSH_FALLBACK.title), {
    body: text(data.body, PUSH_FALLBACK.body),
    tag: text(data.tag, PUSH_TAG),
    icon: '/apple-touch-icon.png',
    requireInteraction: true,
    // An open, focused app rings its own alarm.
    silent: data.silent === true || inFront,
    data: { url: data.url },
  });
}

/** The path of a same-origin URL, or null for anything else. */
function sameOriginPath(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url, self.location.origin);
    if (parsed.origin !== self.location.origin) return null;
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return null;
  }
}

// Tapping a notification brings the app back (or opens it) on the page it points to.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = sameOriginPath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => 'focus' in client);
      if (!open) return self.clients.openWindow(path || '/');
      // The app routes itself: a reload would drop the decryption key held in memory.
      if (path) open.postMessage({ type: 'flowtodo:navigate', path });
      return open.focus();
    })()
  );
});

const shellRequest = () => new Request(self.location.origin + SHELL_KEY);

async function pageResponse(request) {
  const cache = await caches.open(PAGES);
  const cached = (await cache.match(request)) || (await cache.match(shellRequest()));

  const network = fetch(request).then(async (response) => {
    // A redirected response cannot be replayed for a navigation, so it is not stored.
    if (response.ok && !response.redirected) {
      await cache.put(request, response.clone());
      await cache.put(shellRequest(), response.clone());
    }
    return response;
  });

  if (!cached) return network;

  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS)),
    ]);
  } catch {
    network.catch(() => {}); // a late failure must not surface as an unhandled rejection
    return cached;
  }
}

async function assetResponse(request) {
  const cache = await caches.open(ASSETS);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}
