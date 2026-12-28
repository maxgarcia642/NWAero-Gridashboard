/**
 * Tests for the service worker, which decides what a visitor sees when the
 * network drops. It runs here against a small stand-in for the browser's cache.
 *
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectFile } from './helpers.js';

const SITE = 'https://site.test';
const ALERTS = 'https://api.weather.gov/alerts/active?zone=ARC007';
const PAGE = '<script src="/assets/index-a1.js"></script><link href="/assets/index-b2.css">';
const NOTE = `${SITE}/privacy.html`;
const PRIVACY = '<h1>Privacy</h1>';
const OUTAGE = new TypeError('Failed to fetch');

/** Browsers read "/icons.svg" as an address on the site. Node needs the full one. */
class SiteRequest extends Request {
  constructor(input, init) {
    super(typeof input === 'string' ? new URL(input, SITE) : input, init);
  }
}
const addressOf = (request) => new URL(request.url ?? request, SITE).href;

function fakeCaches(fetch) {
  const stores = new Map();
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    const cache = {
      put: async (request, response) => void store.set(addressOf(request), response),
      match: async (request) => store.get(addressOf(request))?.clone(),
      addAll: async (requests) => {
        for (const request of requests) await cache.put(request, await fetch(request));
      },
    };
    return cache;
  };
  return {
    stores,
    open: async (name) => open(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (request, { cacheName } = {}) => {
      for (const name of cacheName ? [cacheName] : stores.keys()) {
        const found = await open(name).match(request);
        if (found) return found;
      }
      return undefined;
    },
  };
}

function startWorker() {
  const worker = { listeners: {}, network: {} };
  const fetch = vi.fn(async (request) => {
    const reply = worker.network[addressOf(request)] ?? worker.network.default;
    const answer = typeof reply === 'function' ? await reply() : reply;
    if (!answer || answer instanceof Error) throw answer ?? OUTAGE;
    return answer.clone();
  });
  const self = {
    location: new URL(SITE),
    clients: { claim: vi.fn() },
    skipWaiting: vi.fn(),
    addEventListener: (type, listener) => {
      worker.listeners[type] = listener;
    },
  };
  worker.fetch = fetch;
  worker.caches = fakeCaches(fetch);
  const code = projectFile('public/sw.js').replace('__BUILD__', 'new');
  new Function('self', 'caches', 'fetch', 'Request', code)(self, worker.caches, fetch, SiteRequest);

  worker.send = async (type) => {
    const jobs = [];
    worker.listeners[type]({ waitUntil: (job) => jobs.push(job) });
    await Promise.all(jobs);
  };
  /** The worker's answer, or undefined when it leaves the request to the browser. */
  worker.reply = async (address, options = {}, jobs = []) => {
    let answer;
    const request = { url: new URL(address, SITE).href, method: 'GET', mode: 'cors', ...options };
    worker.listeners.fetch({
      request,
      waitUntil: (job) => jobs.push(job),
      respondWith: (response) => {
        answer = response;
      },
    });
    return answer;
  };
  /** The same, once the worker has also finished what it does afterwards. */
  worker.ask = async (address, options) => {
    const jobs = [];
    const response = await worker.reply(address, options, jobs);
    await Promise.all(jobs);
    return response;
  };
  worker.open = (address = '/') => worker.ask(address, { mode: 'navigate' });
  return worker;
}

let worker;
beforeEach(async () => {
  worker = startWorker();
  worker.network = {
    default: new Response('file'),
    [`${SITE}/`]: new Response(PAGE),
    [NOTE]: new Response(PRIVACY),
  };
  await worker.send('install');
  await worker.send('activate');
});
afterEach(() => vi.useRealTimers());

describe('installing', () => {
  it('saves the page and every built file the page names', () => {
    const saved = [...worker.caches.stores.get('nwaero-shell-new').keys()];
    expect(saved.map((address) => address.replace(SITE, '')).sort()).toEqual([
      '/',
      '/assets/index-a1.js',
      '/assets/index-b2.css',
      '/favicon.svg',
      '/icons.svg',
      '/manifest.webmanifest',
      '/privacy.html',
    ]);
  });

  it('gives up if the page itself is broken, so the old version stays in place', async () => {
    const other = startWorker();
    other.network = { default: new Response('', { status: 500 }) };
    await expect(other.send('install')).rejects.toThrow('HTTP 500');
  });

  it('removes older versions but keeps the saved data', async () => {
    await worker.caches.open('nwaero-v2.0.0-shell');
    await worker.caches.open('nwaero-data-2');
    await worker.caches.open('another-app');
    await worker.send('activate');
    expect((await worker.caches.keys()).sort()).toEqual([
      'another-app',
      'nwaero-data-2',
      'nwaero-shell-new',
    ]);
  });
});

describe('opening the page', () => {
  it('uses the network while it works', async () => {
    worker.network[`${SITE}/`] = new Response('newer page');
    expect(await (await worker.open()).text()).toBe('newer page');
  });

  it.each([
    ['there is no network', OUTAGE],
    ['the server is broken', new Response('', { status: 503 })],
  ])('falls back on the saved page when %s', async (_why, reply) => {
    worker.network[`${SITE}/`] = reply;
    expect(await (await worker.open()).text()).toBe(PAGE);
  });

  it('hands the new page over whole, with the headers it came with', async () => {
    const headers = { 'Content-Security-Policy': "default-src 'self'" };
    worker.network[`${SITE}/`] = new Response('newer page', { status: 200, headers });
    const page = await worker.open();
    expect(page.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
    expect(await page.text()).toBe('newer page');
  });

  it('stops waiting for a slow network after four seconds', async () => {
    vi.useFakeTimers();
    worker.network[`${SITE}/`] = () => new Promise(() => {});
    const page = worker.open();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await (await page).text()).toBe(PAGE);
  });

  it('stops waiting just the same for a page that starts to arrive and then stalls', async () => {
    vi.useFakeTimers();
    const firstLines = new TextEncoder().encode('<!doctype html>');
    worker.network[`${SITE}/`] = () =>
      new Response(new ReadableStream({ start: (stream) => stream.enqueue(firstLines) }));
    const page = worker.open();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await (await page).text()).toBe(PAGE);
  });

  it('passes on an answer that is not a page, such as a redirect, as it came', async () => {
    worker.network[`${SITE}/`] = new Response(null, { status: 304 });
    expect((await worker.open()).status).toBe(304);
  });

  it('leaves other addresses alone, so a wrong one is not answered with the dashboard', async () => {
    expect(await worker.open('/no-such-page')).toBeUndefined();
  });
});

describe('the privacy note', () => {
  it('comes from the network while that works', async () => {
    worker.network[NOTE] = new Response('newer note');
    expect(await (await worker.open('/privacy.html')).text()).toBe('newer note');
  });

  // Some hosts also serve a page under its name without the ending.
  it.each(['/privacy.html', '/privacy'])(
    'can still be read at %s without a network',
    async (address) => {
      worker.network = {};
      expect(await (await worker.open(address)).text()).toBe(PRIVACY);
    },
  );

  it('is handed over without the mark of a redirect, which a browser would refuse to open', async () => {
    /** What a browser's fetch returns after it followed a redirect to the page. */
    class Redirected extends Response {
      get redirected() {
        return true;
      }
      clone() {
        return new Redirected(PRIVACY, { headers: this.headers });
      }
    }
    const other = startWorker();
    other.network = {
      default: new Response('file'),
      [`${SITE}/`]: new Response(PAGE),
      [NOTE]: new Redirected(PRIVACY, { headers: { 'Content-Type': 'text/html' } }),
    };
    await other.send('install');
    other.network = {};
    const response = await other.open('/privacy');
    expect(response.redirected).toBe(false);
    expect(response.headers.get('Content-Type')).toBe('text/html');
    expect(await response.text()).toBe(PRIVACY);
  });

  it('comes from the saved copy while the server is in trouble', async () => {
    worker.network[NOTE] = new Response('Bad gateway', { status: 502 });
    expect(await (await worker.open('/privacy.html')).text()).toBe(PRIVACY);
  });

  it('is a failure when no copy was saved, and never the dashboard in its place', async () => {
    const other = startWorker();
    other.network = {};
    await expect(other.open('/privacy.html')).rejects.toThrow('Failed to fetch');
    other.network = { default: new Response('Bad gateway', { status: 502 }) };
    expect((await other.open('/privacy.html')).status).toBe(502);
  });
});

describe('data', () => {
  const alerts = (count) => Response.json({ count });

  it('comes from the network, unmarked, while that works', async () => {
    worker.network[ALERTS] = alerts(1);
    const response = await worker.ask(ALERTS);
    expect(await response.json()).toEqual({ count: 1 });
    expect(response.headers.has('X-NWAero-Saved')).toBe(false);
  });

  it.each([
    ['the network is down', OUTAGE],
    ['the source is broken', new Response('', { status: 502 })],
  ])('is the last good answer, with the time it was saved, when %s', async (_why, reply) => {
    const before = Date.now();
    worker.network[ALERTS] = alerts(2);
    await worker.ask(ALERTS);
    worker.network[ALERTS] = reply;
    const response = await worker.ask(ALERTS);
    expect(await response.json()).toEqual({ count: 2 });
    expect(Number(response.headers.get('X-NWAero-Saved'))).toBeGreaterThanOrEqual(before);
  });

  // The page gives up after 30 and 12 seconds, and by then it must have the saved copy.
  it.each([
    ['alerts take more than 28 seconds', ALERTS, 28_000],
    ['anything else takes more than 9', `${SITE}/api/air?lat=36.1&lon=-94.1`, 9000],
  ])('is the last good answer when %s', async (_why, address, limit) => {
    worker.network[address] = alerts(3);
    await worker.ask(address);
    vi.useFakeTimers();
    worker.fetch.mockImplementationOnce((_request, { signal }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const answered = vi.fn();
    const response = worker.ask(address);
    response.then(answered);
    await vi.advanceTimersByTimeAsync(limit - 100);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(await (await response).json()).toEqual({ count: 3 });
  });

  it('is the real answer when that is slow to come, not the saved one', async () => {
    worker.network[ALERTS] = alerts(5);
    await worker.ask(ALERTS);
    vi.useFakeTimers();
    worker.network[ALERTS] = () => new Promise((resolve) => setTimeout(resolve, 20_000, alerts(6)));
    const response = worker.reply(ALERTS);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await (await response).json()).toEqual({ count: 6 });
  });

  it('is a failure when nothing was saved, and never an invented answer', async () => {
    worker.network[ALERTS] = OUTAGE;
    await expect(worker.ask(ALERTS)).rejects.toThrow('Failed to fetch');
    worker.network[ALERTS] = new Response('', { status: 502 });
    expect((await worker.ask(ALERTS)).status).toBe(502);
  });

  it('does not save error answers over good ones', async () => {
    const url = '/api/air?lat=36.1&lon=-94.1';
    worker.network[SITE + url] = alerts(4);
    await worker.ask(url);
    worker.network[SITE + url] = new Response('', { status: 400 });
    expect((await worker.ask(url)).status).toBe(400);
    worker.network[SITE + url] = OUTAGE;
    expect(await (await worker.ask(url)).json()).toEqual({ count: 4 });
  });
});

describe('files', () => {
  it('serves built files from the saved copy, since their names change with their content', async () => {
    worker.fetch.mockClear();
    expect(await (await worker.ask('/assets/index-a1.js')).text()).toBe('file');
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it('saves the map the first time it is used', async () => {
    await worker.ask('/assets/map-c3.js');
    worker.network = {};
    expect(await (await worker.ask('/assets/map-c3.js')).text()).toBe('file');
  });

  it('never touches map pictures, so old weather cannot pass for new', async () => {
    for (const address of [
      'https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/ridge::USCOMP-N0Q-202612230505/6/15/25.png',
      'https://satellitemaps.nesdis.noaa.gov/arcgis/rest/services/x',
      'https://basemap.nationalmap.gov/arcgis/rest/services/y',
    ]) {
      expect(await worker.ask(address)).toBeUndefined();
    }
  });
});
