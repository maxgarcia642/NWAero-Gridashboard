/**
 * NWAero service worker — closes gap G-12.
 *
 * v1 had no offline story at all. A severe-weather dashboard that goes
 * blank the moment the network drops has failed at the one job that
 * matters most, because the network dropping and the weather turning
 * severe are correlated events, not independent ones.
 *
 *   - the page: from the network, or this build's own copy if that fails or drags on
 *   - built files: their names change with their content, so a saved copy is always right
 *   - icons, the manifest and the privacy note: from the network, or this build's own copy
 *   - data: from the network, or the last good answer marked with the time it was saved
 *   - map pictures: left to the network, so that old weather never passes for new
 */

// The build fills this in (see vite.config.js), so each release keeps its own files.
const SHELL = 'nwaero-shell-__BUILD__';
const DATA = 'nwaero-data-2';

// The privacy note is here so that it can still be read without a network.
const FIXED_FILES = ['/icons.svg', '/favicon.svg', '/manifest.webmanifest', '/privacy.html'];
/** A host may also serve a page under its name without the ending. Both get the same copy. */
const SAVED_AS = { '/privacy': '/privacy.html' };
const DATA_HOSTS = ['api.weather.gov', 'air-quality-api.open-meteo.com'];

const PAGE_TIMEOUT = 4000;
/** Both are shorter than the page's own limits, which leaves time to hand over a saved copy. */
const DATA_TIMEOUT = 9000;
const ALERTS_TIMEOUT = 28_000;

/** Everything the page needs to open, found by reading the page itself. */
async function saveShell() {
  const page = await fetch('/', { cache: 'reload' });
  if (!page.ok) throw new Error(`The page returned HTTP ${page.status}`);
  const built = (await page.clone().text()).match(/\/assets\/[\w.-]+/g);
  const cache = await caches.open(SHELL);
  await cache.addAll([
    ...new Set(built),
    ...FIXED_FILES.map((path) => new Request(path, { cache: 'reload' })),
  ]);
  await cache.put('/', page);
}

async function dropOldCopies() {
  const names = await caches.keys();
  const old = names.filter((name) => name.startsWith('nwaero-') && ![SHELL, DATA].includes(name));
  await Promise.all(old.map((name) => caches.delete(name)));
}

/** The same answer with all of its body here already, and no trace of how it came. */
async function complete(response) {
  const { status, statusText, headers } = response;
  return new Response(await response.blob(), { status, statusText, headers });
}

async function openPage(request) {
  const saved = await caches.match('/', { cacheName: SHELL });
  const fresh = fetch(request);
  if (!saved) return fresh;
  const tooSlow = new Promise((resolve) => setTimeout(resolve, PAGE_TIMEOUT, saved));
  const usable = fresh.then((response) => {
    if (response.status >= 500) return saved;
    // The first lines of an answer can arrive at once and the rest never. Read
    // to the end here, so a page that stalls halfway counts as too slow as well.
    return response.ok && response.body ? complete(response) : response;
  });
  return Promise.race([usable, tooSlow]).catch(() => saved);
}

async function openBuiltFile(event) {
  const { request } = event;
  const saved = await caches.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(caches.open(SHELL).then((cache) => cache.put(request, copy)));
  }
  return response;
}

/**
 * A browser will not open a page from a saved answer that reached the worker
 * by way of a redirect. The same answer without that mark is accepted.
 */
const withoutRedirect = (response) => (response?.redirected ? complete(response) : response);

async function openFixedFile(request, path) {
  const saved = async () => withoutRedirect(await caches.match(path, { cacheName: SHELL }));
  try {
    const fresh = await fetch(request);
    // A server in trouble answers too, and this build's own copy says more than its error.
    return fresh.status < 500 ? fresh : ((await saved()) ?? fresh);
  } catch (error) {
    const copy = await saved();
    if (copy) return copy;
    throw error;
  }
}

async function openData(event) {
  const { request } = event;
  const cache = await caches.open(DATA);
  const lastGood = () => cache.match(request, { ignoreVary: true });
  const isAlerts = new URL(request.url).pathname.startsWith('/alerts/');
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), isAlerts ? ALERTS_TIMEOUT : DATA_TIMEOUT);
  try {
    const response = await fetch(request, { signal: limit.signal });
    if (response.status >= 500) return (await lastGood()) ?? response;
    // Read to the end here, so a connection that stalls halfway counts as failed too.
    const body = await response.clone().blob();
    if (response.ok) {
      const headers = {
        'Content-Type': response.headers.get('Content-Type') ?? 'application/json',
        'X-NWAero-Saved': String(Date.now()),
      };
      event.waitUntil(cache.put(request, new Response(body, { headers })));
    }
    return response;
  } catch (error) {
    const saved = await lastGood();
    if (saved) return saved;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(saveShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(dropOldCopies().then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const { origin, hostname, pathname } = new URL(request.url);
  const own = origin === self.location.origin;
  const fixed = SAVED_AS[pathname] ?? pathname;

  if (DATA_HOSTS.includes(hostname) || (own && pathname.startsWith('/api/'))) {
    event.respondWith(openData(event));
  } else if (own && request.mode === 'navigate' && ['/', '/index.html'].includes(pathname)) {
    event.respondWith(openPage(request));
  } else if (own && pathname.startsWith('/assets/')) {
    event.respondWith(openBuiltFile(event));
  } else if (own && FIXED_FILES.includes(fixed)) {
    event.respondWith(openFixedFile(request, fixed));
  }
});
