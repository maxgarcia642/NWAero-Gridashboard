/**
 * Tests for the page as a whole: what it shows while a source is slow or down,
 * and what happens to the alerts when someone switches city or language.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../src/i18n/en.js';
import es from '../src/i18n/es.js';
import saved from './fixtures/alerts.json';
import { openPage, STORM_NIGHT, stubNetwork } from './helpers.js';

const map = vi.hoisted(() => ({
  setAlerts: vi.fn(),
  setCity: vi.fn(),
  setLanguage: vi.fn(),
}));
vi.mock('../src/panels/map.js', () => ({ mountMap: () => map }));

const OUTAGE = new TypeError('Failed to fetch');
const panel = () => document.querySelector('#alertsPanel');
const stamp = () => panel().querySelector('.panel-stamp').textContent;
const firstGroup = () => panel().querySelector('.alert-group')?.textContent;
const problem = () => panel().querySelector('.panel-problem')?.textContent;
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);

function pick(selector, value) {
  const select = document.querySelector(selector);
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

/** What the grid function answers while its key has not been set. */
const noKey = () =>
  Response.json(
    { error: 'unconfigured', message: 'EIA_API_KEY is not set for this site' },
    { status: 503 },
  );

/**
 * Opens the page. The reply for alerts may change while it is open.
 * @param {Array} more routes that go before the usual ones
 */
async function open(alerts, grid = noKey, more = []) {
  const source = { alerts, asked: 0 };
  stubNetwork([
    ...more,
    [
      'alerts/active',
      () => {
        source.asked += 1;
        return typeof source.alerts === 'function' ? source.alerts() : source.alerts;
      },
    ],
    ['/stations/', { features: [] }],
    ['/api/grid', grid],
    ['/api/', {}],
    ['open-meteo', {}],
  ]);
  await import('../src/app.js');
  await wait(100);
  return source;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: STORM_NIGHT });
  localStorage.clear();
  openPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a slow source', () => {
  it('is named as slow after five seconds, in the language of the moment', async () => {
    await open(() => new Promise(() => {}));
    await wait(4000);
    expect(stamp()).toBe('');
    await wait(1000);
    expect(stamp()).toBe(en['status.slow']);
    pick('#langSelect', 'es');
    expect(stamp()).toBe('');
    await wait(5000);
    expect(stamp()).toBe(es['status.slow']);
  });

  it('is not mentioned again once it has answered', async () => {
    await open(() => new Promise((resolve) => setTimeout(resolve, 20_000, saved)));
    await wait(19_000);
    expect(stamp()).toBe(en['status.slow']);
    await wait(10_000);
    expect(stamp()).toBe('');
    expect(firstGroup()).toBe('Springdale area');
  });

  it('leaves the list from the last visit up while it waits, marked as old', async () => {
    const headers = { 'X-NWAero-Saved': String(STORM_NIGHT - 10 * 60_000) };
    vi.stubGlobal('caches', { match: async () => Response.json(saved, { headers }) });
    await open(() => new Promise((resolve) => setTimeout(resolve, 20_000, { features: [] })));
    await wait(4000);
    expect(firstGroup()).toBeUndefined();
    await wait(1000);
    expect(firstGroup()).toBe('Springdale area');
    expect(problem()).toBe('Alerts could not be updated. This list is from 10:58 PM CST.');
    expect(stamp()).toBe(en['status.slow']);

    await wait(15_000);
    expect(panel().textContent).toContain(en['alerts.none']);
    expect(problem()).toBeUndefined();
    expect(stamp()).toBe('');
  });
});

describe('a panel that still needs its key', () => {
  const status = (id) => document.querySelector(`#${id} .feed-status`).textContent;

  it('says so in its corner, instead of "Live"', async () => {
    await open(saved);
    expect(status('alertsPanel')).toBe(en['status.ok']);
    expect(status('gridPanel')).toBe(en['status.off']);
    pick('#langSelect', 'es');
    expect(status('gridPanel')).toBe(es['status.off']);
  });

  it('says the same for a copy that an older version saved, instead of "Old data"', async () => {
    // Before 2.1 the function said this with a calm 200, which the service worker kept.
    const headers = { 'X-NWAero-Saved': String(STORM_NIGHT) };
    await open(saved, () => Response.json({ error: 'unconfigured', series: [] }, { headers }));
    expect(status('gridPanel')).toBe(en['status.off']);
    expect(document.querySelector('#gridPanel .panel-stamp').textContent).toBe('');
  });
});

describe('the forecast', () => {
  const link = () => document.querySelector('#wxForecast');

  it('is the weather service’s own, for whichever city is chosen', async () => {
    // Before any script has run, the link already leads somewhere useful.
    expect(link().href).toBe('https://forecast.weather.gov/MapClick.php?lat=36.1867&lon=-94.1288');
    localStorage.setItem('nwaero.city', JSON.stringify('fay'));
    await open(saved);
    expect(link().href).toBe('https://forecast.weather.gov/MapClick.php?lat=36.0649&lon=-94.1618');
    pick('#citySelect', 'rog');
    expect(link().href).toBe('https://forecast.weather.gov/MapClick.php?lat=36.372&lon=-94.1069');
    expect(link().target).toBe('_blank');
    expect(link().rel).toBe('noopener noreferrer');
  });

  it('says in Spanish that the page it opens is in English', async () => {
    await open(saved);
    pick('#langSelect', 'es');
    expect(link().textContent.trim()).toBe(es['weather.forecast']);
    expect(es['weather.forecast']).toContain('en inglés');
  });
});

describe('a figure from a model', () => {
  const corner = () => document.querySelector('#airPanel .feed-status');
  const model = { current: { time: STORM_NIGHT / 1000, us_aqi: 30, pm2_5: 1.7, ozone: 66 } };

  it('is called an estimate in its corner, because "Live" would call it a reading', async () => {
    await open(saved, noKey, [['open-meteo', model]]);
    expect(corner().textContent).toBe(en['status.estimate']);
    expect(corner().className).toBe('feed-status status-estimate');
    pick('#langSelect', 'es');
    expect(corner().textContent).toBe(es['status.estimate']);
  });

  it('gives way to "Live" once a monitor nearby has a reading', async () => {
    const observedAt = new Date(STORM_NIGHT - 40 * 60_000).toISOString();
    const measurements = [{ location: 'Near', miles: 2, value: 12, observedAt }];
    await open(saved, noKey, [['/api/air', { measurements }]]);
    expect(corner().textContent).toBe(en['status.ok']);
  });
});

describe('switching city', () => {
  it('sorts the alerts at hand for the new city, without asking for them again', async () => {
    // This one covers Rogers and ends 4.4 miles from the center of Springdale.
    const isHere = () =>
      map.setAlerts.mock.lastCall[0].find(({ key }) => key.endsWith('TO.W.0085')).here;
    const source = await open(saved);
    expect(firstGroup()).toBe('Springdale area');
    expect(document.title).toBe('⚠ Tornado Warning: Springdale');
    expect(isHere()).toBe(false);

    pick('#citySelect', 'rog');
    expect(firstGroup()).toBe('Rogers area');
    expect(document.title).toBe('⚠ Tornado Warning: Rogers');
    expect(isHere()).toBe(true);
    expect(document.querySelector('#alertAnnouncer').textContent).toContain('Rogers area');
    expect(source.asked).toBe(1);
  });

  it('also works while the first answer is still on its way', async () => {
    await open(() => new Promise((resolve) => setTimeout(resolve, 8000, saved)));
    pick('#citySelect', 'rog');
    await wait(8000);
    expect(firstGroup()).toBe('Rogers area');
  });

  it('takes the numbers of the city before down at once, whatever becomes of the new ones', async () => {
    const text = (selector) => document.querySelector(selector).textContent;
    const reading = {
      timestamp: new Date(STORM_NIGHT - 20 * 60_000).toISOString(),
      textDescription: 'Light Rain',
      temperature: { value: 12 },
      dewpoint: { value: 11 },
    };
    const model = { current: { time: STORM_NIGHT / 1000, us_aqi: 30, pm2_5: 1.7, ozone: 66 } };
    const never = () => new Promise(() => {});
    const source = { air: () => model };
    await open(saved, noKey, [
      ['/stations/KASG/', { features: [{ properties: reading }] }],
      ['/stations/KROG/', never],
      ['open-meteo', () => source.air()],
    ]);
    expect(text('#wxTemp')).toBe('54');
    expect(text('#wxObservedAt')).toContain('Springdale Municipal Airport');
    expect(text('#airBody .air-source')).toMatch(/^Model estimate for Springdale/);

    // The airport at Rogers is slow to answer, and so is the model from here on.
    source.air = never;
    pick('#citySelect', 'rog');
    expect(text('#wxTemp')).toBe('—');
    expect(text('#wxDewpoint')).toBe('—');
    expect(text('#wxConditions')).toBe(en['weather.loading']);
    expect(text('#wxObservedAt')).toBe('');
    expect(text('#airBody')).toBe(en['air.loading']);
    pick('#langSelect', 'es');
    expect(text('#wxConditions')).toBe(es['weather.loading']);
    expect(text('#airBody')).toBe(es['air.loading']);
  });

  it('does not show the reading of the city before as the old one of a city that fails', async () => {
    const text = (selector) => document.querySelector(selector).textContent;
    const reading = {
      timestamp: new Date(STORM_NIGHT - 20 * 60_000).toISOString(),
      temperature: { value: 12 },
    };
    const source = { weather: { features: [{ properties: reading }] } };
    await open(saved, noKey, [['/stations/', () => source.weather]]);
    expect(text('#wxTemp')).toBe('54');
    source.weather = OUTAGE;
    pick('#citySelect', 'rog');
    await wait(1000);
    expect(text('#wxTemp')).toBe('—');
    expect(text('#wxConditions')).toBe(en['weather.failed']);
    expect(document.querySelector('#wxNotice').hidden).toBe(true);
  });
});

describe('an old list', () => {
  const OLD = 'Alerts could not be updated. This list is from 11:08 PM CST.';

  it('is still marked as old after a change of city or language', async () => {
    const source = await open(saved);
    expect(problem()).toBeUndefined();
    source.alerts = OUTAGE;
    await wait(60_000);
    expect(problem()).toBe(OLD);
    pick('#citySelect', 'rog');
    expect(firstGroup()).toBe('Rogers area');
    expect(problem()).toBe(OLD);

    // The next try is under way, and may take a while to fail.
    source.alerts = () => new Promise(() => {});
    await wait(15_000);
    pick('#langSelect', 'es');
    expect(problem()).toContain('No se pudieron actualizar las alertas.');
  });

  it('lets go of a warning that ended while the weather service could not be reached', async () => {
    const isRed = () => document.body.classList.contains('has-severe');
    // Without the watch, which is in force until 2 AM and would keep the page red.
    const warnings = saved.features.filter(
      ({ properties }) => properties.event !== 'Tornado Watch',
    );
    const source = await open({ ...saved, features: warnings });
    expect(document.title).toBe('⚠ Tornado Warning: Springdale');
    expect(isRed()).toBe(true);

    // The last warning for Springdale ends at 11:30 PM. Every try after that fails as well.
    source.alerts = OUTAGE;
    await wait(30 * 60_000);
    expect(problem()).toContain('Alerts could not be updated.');
    expect(document.title).toBe(`${en['app.title']} — ${en['app.tagline']}`);
    expect(isRed()).toBe(false);
  });
});
