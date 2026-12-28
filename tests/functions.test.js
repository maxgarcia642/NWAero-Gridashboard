/**
 * Tests for the two Netlify functions that hold a secret key, and for the
 * headers the site is served with.
 *
 * @vitest-environment node
 */

import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import air, { config as airConfig } from '../netlify/functions/air.js';
import grid, { config as gridConfig } from '../netlify/functions/grid.js';
import { AGENT } from '../netlify/shared/source.js';
import { headersFor, readHeaderRules } from '../scripts/netlify-local.js';
import { CITIES, CONFIG } from '../src/core/config.js';
import { projectFile, stubNetwork } from './helpers.js';

const KEY = 'test-key-1234';
const recent = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

beforeEach(() => {
  vi.stubEnv('OPENAQ_API_KEY', KEY);
  vi.stubEnv('EIA_API_KEY', KEY);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('/api/air', () => {
  const ask = (query = 'lat=36.1867&lon=-94.1288') =>
    air(new Request(`https://site.test/api/air?${query}`));

  const place = (id, lat, minutes, sensor = 'pm25') => ({
    id,
    name: `Monitor ${id}`,
    coordinates: { latitude: lat, longitude: -94.1288 },
    datetimeLast: minutes === null ? null : { utc: recent(minutes) },
    sensors: [
      { id: id * 10, parameter: { name: 'o3' } },
      { id: id * 10 + 1, parameter: { name: sensor } },
    ],
  });
  const latest = (id, value, minutes = 40) => ({
    results: [
      { sensorsId: id * 10, value: 0.03, datetime: { utc: recent(minutes) } },
      { sensorsId: id * 10 + 1, value, datetime: { utc: recent(minutes) } },
    ],
  });

  it('is served at the address the page asks', () => {
    expect(airConfig.path).toBe(CONFIG.PROXY_AIR);
  });

  it.each([
    '',
    'lat=36.1',
    'lat=&lon=',
    'lat=48.85&lon=2.35',
    'lat=abc&lon=-94',
    'lat=1e9&lon=-94',
    // In Northwest Arkansas, but not a city the page offers.
    'lat=36.2&lon=-94.2',
    // One city's latitude with another's longitude.
    'lat=36.1867&lon=-94.2088',
    // Springdale, spelled in ways the page never uses. Each would be a new cache entry.
    'lat=36.18670&lon=-94.1288',
    'lat=3.61867e1&lon=-94.1288',
    'lat=36.1867&lon=-94.1288&lat=36.2',
  ])('refuses "%s" without spending a request on it', async (query) => {
    // v2 turned a missing coordinate into 0 and asked for the Gulf of Guinea.
    const requests = stubNetwork([]);
    const response = await ask(query);
    expect(response.status).toBe(400);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(requests).toHaveLength(0);
  });

  it.each(CITIES)('answers for $name, as the page asks for it', async ({ lat, lon }) => {
    const requests = stubNetwork([['/locations?', { results: [] }]]);
    const response = await ask(`lat=${lat}&lon=${lon}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ configured: true, measurements: [] });
    expect(new URL(requests[0].url).searchParams.get('coordinates')).toBe(`${lat},${lon}`);
  });

  it('answers calmly when no key is set, and asks nobody', async () => {
    vi.stubEnv('OPENAQ_API_KEY', '');
    const requests = stubNetwork([]);
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'unconfigured',
      message: 'OPENAQ_API_KEY is not set for this site',
    });
    expect(requests).toHaveLength(0);
  });

  it('returns the nearest monitors that are still reporting', async () => {
    const results = [
      place(1, 36.4, 30),
      place(2, 36.2, 45),
      place(3, 36.19, 60 * 24 * 400), // Fell silent over a year ago.
      place(4, 36.21, 20, 'pm10'),
      place(5, 36.19, null),
      place(6, 36.3, 10),
    ];
    const requests = stubNetwork([
      ['/locations/1/latest', latest(1, 9.5)],
      ['/locations/2/latest', latest(2, 7.25)],
      ['/locations/6/latest', latest(6, -999)], // Out of order.
      ['/locations?', { results }],
    ]);
    const response = await ask();
    const { measurements } = await response.json();
    expect(measurements.map(({ location, value }) => [location, value])).toEqual([
      ['Monitor 2', 7.25],
      ['Monitor 1', 9.5],
    ]);
    expect(measurements[0].miles).toBeCloseTo(0.92, 2);
    expect(Date.now() - Date.parse(measurements[0].observedAt)).toBeLessThan(3 * 3_600_000);

    expect(requests).toHaveLength(4);
    for (const { url, options } of requests) {
      expect(options.headers['X-API-Key']).toBe(KEY);
      expect(url).not.toContain(KEY);
      // Every request says who is asking, so the source can reach the maintainer.
      expect(options.headers['User-Agent']).toBe(AGENT);
    }
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=600');
    expect(response.headers.get('Netlify-Vary')).toBe('query=lat|lon');
  });

  it('keeps the monitors that answered when another one fails', async () => {
    stubNetwork([
      ['/locations/1/latest', new Response('', { status: 500 })],
      ['/locations/2/latest', latest(2, 7)],
      ['/locations?', { results: [place(1, 36.19, 5), place(2, 36.2, 5)] }],
    ]);
    const { measurements } = await (await ask()).json();
    expect(measurements.map(({ location }) => location)).toEqual(['Monitor 2']);
  });

  it.each([
    ['refuses', new Response('', { status: 401 }), 502],
    ['cannot be reached', new TypeError('fetch failed'), 504],
    ['sends something else', new Response('<html>'), 502],
  ])('reports a failure that is not stored when OpenAQ %s', async (_why, reply, status) => {
    stubNetwork([['/locations?', reply]]);
    const response = await ask();
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).not.toContain(KEY);
  });
});

describe('/api/grid', () => {
  const rows = (list) => ({ response: { data: list } });

  it('is served at the address the page asks', () => {
    expect(gridConfig.path).toBe(CONFIG.PROXY_GRID);
  });

  it('answers the address as the page asks it', async () => {
    const requests = stubNetwork([['api.eia.gov', rows([])]]);
    const response = await grid(new Request(`https://site.test${CONFIG.PROXY_GRID}`));
    expect(response.status).toBe(200);
    expect(requests).toHaveLength(1);
  });

  // Netlify keeps one copy per lat and lon, and this answer is the same for all of them.
  it.each(['lat=1', 'lat=36.1867&lon=-94.1288', 'hours=96'])(
    'takes no parameters, and refuses "%s" without spending a request on it',
    async (query) => {
      const requests = stubNetwork([['api.eia.gov', rows([])]]);
      const response = await grid(new Request(`https://site.test/api/grid?${query}`));
      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.has('Netlify-CDN-Cache-Control')).toBe(false);
      expect(requests).toHaveLength(0);
    },
  );

  it('says that a key is missing instead of failing', async () => {
    vi.stubEnv('EIA_API_KEY', '');
    const requests = stubNetwork([]);
    const response = await grid();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'unconfigured',
      message: 'EIA_API_KEY is not set for this site',
    });
    expect(requests).toHaveLength(0);
  });

  it('puts the hours in order, in UTC, and skips the ones nobody reported', async () => {
    stubNetwork([
      [
        'api.eia.gov',
        rows([
          { period: '2026-12-23T05', value: '33120' },
          { period: '2026-12-23T04', value: null },
          { period: '2026-12-23T03', value: '' },
          { period: '2026-12-23T02', value: '0' },
          { period: 'latest', value: '30000' },
          { period: '2026-12-23T01', value: '32985' },
        ]),
      ],
    ]);
    const response = await grid();
    expect(await response.json()).toEqual({
      series: [
        { time: '2026-12-23T01:00Z', megawatts: 32985 },
        { time: '2026-12-23T05:00Z', megawatts: 33120 },
      ],
    });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=600');
  });

  it('never passes on the key, which EIA wants inside the address', async () => {
    const requests = stubNetwork([['api.eia.gov', new Response('', { status: 403 })]]);
    const response = await grid();
    expect(requests[0].url).toContain(KEY);
    expect(response.status).toBe(502);
    expect(await response.text()).toBe('{"error":"EIA responded 403"}');
  });

  it('says who is asking, and where to find the project', async () => {
    const requests = stubNetwork([['api.eia.gov', { response: { data: [] } }]]);
    await grid();
    expect(requests[0].options.headers['User-Agent']).toBe(AGENT);
    expect(AGENT).toMatch(/^NWAero \(https:\/\/github\.com\/[\w-]+\/[\w-]+\)$/);
  });

  it.each([
    ['is slow', Object.assign(new Error('slow'), { name: 'TimeoutError' }), 504, 'EIA timed out'],
    ['sends something else', new Response('<html>'), 502, 'EIA sent an unreadable answer'],
  ])('reports it in plain words when EIA %s', async (_why, reply, status, error) => {
    stubNetwork([['api.eia.gov', reply]]);
    const response = await grid();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('an answer that a key is missing', () => {
  it('is an error, so that a monitor sees it, and is not asked for again every second', async () => {
    vi.stubEnv('EIA_API_KEY', '');
    const response = await grid();
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
  });
});

describe('the headers in netlify.toml', () => {
  const rules = readHeaderRules(projectFile('netlify.toml'));
  const policy = Object.fromEntries(
    headersFor(rules, '/')
      ['Content-Security-Policy'].split(';')
      .map((part) => part.trim().split(' '))
      .map(([name, ...values]) => [name, values]),
  );

  it('apply to the paths they are meant for', () => {
    expect(headersFor(rules, '/assets/map-abc.js')).toMatchObject({
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    expect(headersFor(rules, '/sw.js')['Cache-Control']).toBe('no-cache');
    expect(headersFor(rules, '/')).not.toHaveProperty('Cache-Control');
    // The host does not know the ending, so the type has to be named.
    expect(headersFor(rules, '/manifest.webmanifest')['Content-Type']).toMatch(
      /^application\/manifest\+json\b/,
    );
    expect(headersFor(rules, '/')).not.toHaveProperty('Content-Type');
  });

  it('allow no code or styles from other sites', () => {
    for (const name of ['default-src', 'script-src', 'worker-src', 'style-src', 'font-src']) {
      expect(policy[name]).toEqual(["'self'"]);
    }
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['frame-ancestors']).toEqual(["'none'"]);
  });

  it('never allow inline code, eval or a wildcard, however convenient that would be', () => {
    const text = headersFor(rules, '/')['Content-Security-Policy'];
    expect(text).not.toMatch(/unsafe-|\*|\bhttp:/);
    const outside = Object.values(policy)
      .flat()
      .filter((value) => !value.startsWith("'"));
    for (const value of outside) {
      expect(value).toMatch(/^(https:\/\/[\w-]+(\.[\w-]+)+|data:|blob:)$/);
    }
    // The map makes pictures inside the page. Nothing else may come from there.
    for (const [name, values] of Object.entries(policy)) {
      if (name === 'img-src') continue;
      expect(values).not.toContain('data:');
      expect(values).not.toContain('blob:');
    }
    expect(policy['base-uri']).toEqual(["'self'"]);
    expect(policy['form-action']).toEqual(["'none'"]);
  });

  it('cover the privacy page in the same way', () => {
    const page = headersFor(rules, '/');
    const note = headersFor(rules, '/privacy.html');
    for (const name of ['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy']) {
      expect(note[name]).toBe(page[name]);
      expect(note[name]).toBeTruthy();
    }
  });

  /** Pages the site only links to. A reader opens them; the page itself asks them for nothing. */
  const LINKED_ONLY = [
    'https://creativecommons.org',
    'https://forecast.weather.gov',
    'https://open-meteo.com',
    'https://openaq.org',
    'https://www.airnow.gov',
    'https://www.eia.gov',
    'https://www.weather.gov',
  ];

  it('let the page reach every source it uses', () => {
    // A source that is missing here works on localhost and fails once deployed.
    const files = readdirSync(resolve(import.meta.dirname, '../src'), { recursive: true })
      .filter((name) => /\.js(on)?$/.test(name))
      .map((name) => projectFile(`src/${name}`));
    const hosts = new Set(files.join().match(/https:\/\/[\w.-]+/g));
    expect(hosts.size).toBeGreaterThan(15);
    const allowed = [...policy['connect-src'], ...policy['img-src']];
    // A host that is new here is a source, which the policy has to allow, or a
    // page behind a link, which belongs in the list above. The code cannot tell.
    const unknown = [...hosts].filter(
      (host) => !allowed.includes(host) && !LINKED_ONLY.includes(host),
    );
    expect(unknown).toEqual([]);
    // The list holds no source, and nothing that has since left the code.
    expect(LINKED_ONLY.filter((host) => allowed.includes(host) || !hosts.has(host))).toEqual([]);
  });
});
