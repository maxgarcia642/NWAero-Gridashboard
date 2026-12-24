/**
 * Tests for the weather, air and grid panels: what they show when a source is
 * silent, late or missing, which is when a dashboard is most likely to mislead.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cityById } from '../src/core/config.js';
import en from '../src/i18n/en.js';
import es from '../src/i18n/es.js';
import { setLanguage } from '../src/i18n/index.js';
import { loadAir, renderAir, renderAirError, renderAirLoading } from '../src/panels/air.js';
import { loadGrid, renderGrid, renderGridError } from '../src/panels/grid.js';
import { axisTicks, hourMarks } from '../src/panels/grid-chart.js';
import {
  loadWeather,
  renderWeather,
  renderWeatherError,
  renderWeatherLoading,
} from '../src/panels/weather.js';
import { openPage, STORM_NIGHT, stubNetwork } from './helpers.js';

const springdale = cityById('spr');
const text = (selector) => document.querySelector(selector).textContent;
/** A line about a value turns amber once the value is older than it should be. */
const isAmber = (selector) => document.querySelector(selector).classList.contains('is-old');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: STORM_NIGHT });
  openPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLanguage('en');
});

/* ---------------------------------------------------------------- */

const report = (minutesAgo, changes = {}) => {
  const values = {
    temperature: 12,
    dewpoint: 11,
    relativeHumidity: 93.5,
    windSpeed: 18.5,
    windDirection: 240,
    windGust: null,
    visibility: 8047,
    barometricPressure: 100980,
    ...changes,
  };
  const properties = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, { value }]),
  );
  properties.timestamp = new Date(STORM_NIGHT - minutesAgo * 60_000).toISOString();
  properties.textDescription = 'Light Rain and Fog/Mist';
  return { properties };
};
const station = (id, ...features) => [`/stations/${id}/`, { features }];
const silent = ['/stations/', { features: [] }];

describe('weather', () => {
  it('uses the city’s own station and asks no other while that one is fresh', async () => {
    const requests = stubNetwork([station('KASG', report(20)), silent]);
    const obs = await loadWeather(springdale);
    expect(obs).toMatchObject({ stale: false, station: { id: 'KASG' } });
    expect(requests).toHaveLength(1);

    renderWeather(obs);
    expect(text('#wxTemp')).toBe('54');
    expect(text('#wxWind')).toBe('11 mph');
    // v1 printed "None" here, as if the gusts had been measured at zero.
    expect(text('#wxGusts')).toBe('—');
    expect(text('#wxObservedAt')).toBe(
      'National Weather Service, Springdale Municipal Airport (KASG), as of 10:48 PM CST',
    );
    expect(isAmber('#wxObservedAt')).toBe(false);
    expect(document.querySelector('#wxNotice').hidden).toBe(true);
  });

  it('skips a newer report that has no temperature in it', async () => {
    stubNetwork([station('KASG', report(5, { temperature: null }), report(25)), silent]);
    expect((await loadWeather(springdale)).observedAt).toBe(STORM_NIGHT - 25 * 60_000);
  });

  it('borrows the nearest fresh station when the own one is silent, and says so', async () => {
    stubNetwork([
      station('KASG', report(26 * 60)),
      station('KROG', report(200)),
      station('KVBT', report(15)),
      station('KFYV', report(10)),
      silent,
    ]);
    const obs = await loadWeather(springdale);
    expect(obs.station.id).toBe('KVBT');
    renderWeather(obs);
    expect(text('#wxNotice')).toBe(
      'Springdale Municipal Airport last reported 1 d ago, so this is Bentonville Municipal Airport, 12 mi away.',
    );
  });

  it('prefers a complete report over a slightly nearer one without humidity', async () => {
    stubNetwork([
      station('KVBT', report(15, { relativeHumidity: null })),
      station('KFYV', report(15)),
      silent,
    ]);
    expect((await loadWeather(springdale)).station.id).toBe('KFYV');
  });

  it('marks the reading as old when nobody nearby has a newer one', async () => {
    stubNetwork([station('KASG', report(300)), station('KVBT', report(200)), silent]);
    const obs = await loadWeather(springdale);
    expect(obs).toMatchObject({ stale: true, station: { id: 'KVBT' } });
    renderWeather(obs);
    expect(text('#wxNotice')).toMatch(/^This reading is old/);
    expect(isAmber('#wxObservedAt')).toBe(true);
  });

  it('fails when no station answers, and keeps the last reading up with its time', async () => {
    stubNetwork([['/stations/', new TypeError('Failed to fetch')]]);
    await expect(loadWeather(springdale)).rejects.toMatchObject({ kind: 'network' });

    stubNetwork([station('KASG', report(20)), silent]);
    renderWeatherError(null, await loadWeather(springdale));
    expect(text('#wxTemp')).toBe('54');
    expect(text('#wxNotice')).toBe('Readings could not be updated. This one is from 10:48 PM CST.');
    expect(isAmber('#wxObservedAt')).toBe(true);
    renderWeatherError(null, null);
    expect(text('#wxTemp')).toBe('—');
    // Without a reading there is no time to give, but the source is still named.
    expect(text('#wxObservedAt')).toBe('Source: National Weather Service');
    expect(isAmber('#wxObservedAt')).toBe(false);
  });

  it('describes the sky in Spanish', async () => {
    setLanguage('es');
    stubNetwork([station('KASG', report(20)), silent]);
    renderWeather(await loadWeather(springdale));
    expect(text('#wxConditions')).toBe('Lluvia ligera y niebla o neblina');
    expect(text('#wxWindDir')).toBe('OSO');
  });

  it('does not read a Spanish line out as English after a sky it could not translate', async () => {
    const sky = () => document.querySelector('#wxConditions');
    setLanguage('es');
    stubNetwork([station('KASG', report(20)), silent]);
    const reading = await loadWeather(springdale);
    renderWeather({ ...reading, conditions: 'Volcanic Ash' });
    expect(text('#wxConditions')).toBe('Volcanic Ash');
    expect(sky().lang).toBe('en');

    renderWeatherError(null, null);
    expect(text('#wxConditions')).toBe(es['weather.failed']);
    expect(sky().hasAttribute('lang')).toBe(false);
    // The colour and the hint of the dewpoint went with the reading, too.
    expect(document.querySelector('#wxDewpoint').className).toBe('dewpoint-unknown');
    expect(document.querySelector('#wxDewpoint').title).toBe('');
    // And the line keeps up with the language for as long as it stands there.
    setLanguage('en');
    expect(text('#wxConditions')).toBe(en['weather.failed']);
  });

  it('goes back to how the page starts out when another city is chosen', async () => {
    stubNetwork([station('KASG', report(300)), silent]);
    renderWeather(await loadWeather(springdale));
    expect(isAmber('#wxObservedAt')).toBe(true);
    expect(document.querySelector('#wxNotice').hidden).toBe(false);

    renderWeatherLoading();
    for (const number of ['#wxTemp', '#wxDewpoint', '#wxWind', '#wxHumidity', '#wxPressure']) {
      expect(text(number)).toBe('—');
    }
    expect(text('#wxConditions')).toBe(en['weather.loading']);
    expect(text('#wxApparent')).toBe('');
    expect(text('#wxObservedAt')).toBe('');
    expect(isAmber('#wxObservedAt')).toBe(false);
    expect(document.querySelector('#wxNotice').hidden).toBe(true);
    setLanguage('es');
    expect(text('#wxConditions')).toBe(es['weather.loading']);
  });
});

/* ---------------------------------------------------------------- */

const monitor = (location, miles, value, minutesAgo) => ({
  location,
  miles,
  value,
  observedAt: new Date(STORM_NIGHT - minutesAgo * 60_000).toISOString(),
});
const model = { current: { time: STORM_NIGHT / 1000, us_aqi: 30, pm2_5: 1.7, ozone: 66 } };
/** What a function answers while its key has not been set for the site. */
const noKey = (setting) => () =>
  Response.json(
    { error: 'unconfigured', message: `${setting} is not set for this site` },
    { status: 503 },
  );

describe('air quality', () => {
  it('shows the nearest monitor with a recent reading', async () => {
    const measurements = [
      monitor('Far', 9, 80, 30),
      monitor('Near but old', 1, 200, 400),
      monitor('Near', 2, 12, 40),
    ];
    stubNetwork([['/api/air', { configured: true, measurements }]]);
    const result = await loadAir(springdale);
    expect(result).toMatchObject({ kind: 'measured', aqi: { key: 'moderate' } });
    renderAir(result);
    expect(text('.air-source')).toBe('Measured at Near, as of 10:28 PM CST');
    expect(document.querySelectorAll('.air-row')).toHaveLength(2);
  });

  it('credits OpenAQ and whoever runs the monitors, and says what one reading leaves out', async () => {
    const measurements = [
      { ...monitor('Near', 2, 12, 40), provider: 'AirNow' },
      { ...monitor('Far', 9, 80, 30), provider: 'AirNow' },
      monitor('Of unknown origin', 12, 20, 30),
    ];
    stubNetwork([['/api/air', { measurements }]]);
    renderAir(await loadAir(springdale));
    const note = document.querySelector('#airBody .panel-footnote');
    expect(note.textContent).toContain('Source: OpenAQ (opens in a new tab) (AirNow). ');
    expect(note.querySelector('a').href).toBe('https://openaq.org/');
    expect(note.textContent).toContain(en['air.footMeasured']);
  });

  it.each([
    ['there is no key', noKey('OPENAQ_API_KEY')],
    ['no monitor is recent', { measurements: [monitor('Old', 1, 5, 600)] }],
    ['the monitors cannot be reached', new TypeError('Failed to fetch')],
  ])('falls back on the model when %s, and calls it an estimate', async (_why, reply) => {
    stubNetwork([
      ['/api/air', reply],
      ['open-meteo', model],
    ]);
    const result = await loadAir(springdale);
    expect(result).toMatchObject({ kind: 'model', aqi: { aqi: 30, key: 'good' } });
    renderAir(result);
    expect(text('.air-source')).toMatch(/^Model estimate for Springdale, not a measurement/);
    expect(text('.aqi-gauge .visually-hidden')).toBe('Air quality index 30, Good');
  });

  it('says that the monitors are not set up, but only when that is the reason', async () => {
    const note = () => text('#airBody .panel-footnote');
    stubNetwork([
      ['/api/air', noKey('OPENAQ_API_KEY')],
      ['open-meteo', model],
    ]);
    renderAir(await loadAir(springdale));
    expect(note()).toContain(en['air.noMonitors']);

    stubNetwork([
      ['/api/air', new TypeError('Failed to fetch')],
      ['open-meteo', model],
    ]);
    renderAir(await loadAir(springdale));
    expect(note()).not.toContain(en['air.noMonitors']);
  });

  it('turns its source line amber when an update fails', async () => {
    stubNetwork([
      ['/api/air', { measurements: [] }],
      ['open-meteo', model],
    ]);
    const last = await loadAir(springdale);
    renderAir(last);
    expect(text('.air-source')).toBe(
      'Model estimate for Springdale, not a measurement, as of 11:08 PM CST',
    );
    expect(isAmber('.air-source')).toBe(false);
    renderAirError(null, last);
    expect(isAmber('.air-source')).toBe(true);
    expect(text('.panel-problem')).toContain('11:08 PM CST');
  });

  it('does not suggest that the air is clean when nothing could be loaded', async () => {
    stubNetwork([
      ['/api/air', new TypeError('Failed to fetch')],
      ['open-meteo', { error: true }],
    ]);
    await expect(loadAir(springdale)).rejects.toThrow();
    renderAirError(null, null);
    expect(text('#airBody')).toContain('does not mean the air is clean');
  });

  it('goes back to how the page starts out when another city is chosen', async () => {
    const start = document.querySelector('#airBody').innerHTML.trim();
    stubNetwork([
      ['/api/air', { measurements: [] }],
      ['open-meteo', model],
    ]);
    renderAir(await loadAir(springdale));
    expect(text('#airBody')).not.toBe(en['air.loading']);
    renderAirLoading();
    expect(document.querySelector('#airBody').innerHTML.trim()).toBe(start);
    setLanguage('es');
    expect(text('#airBody')).toBe(es['air.loading']);
  });
});

/* ---------------------------------------------------------------- */

const hours = (count, latest = 1) =>
  Array.from({ length: count }, (_, i) => ({
    time: new Date(STORM_NIGHT - 8 * 60_000 - (latest + i) * 3_600_000).toISOString(),
    megawatts: 30_000 + 5000 * Math.sin(i / 4),
  }));

describe('grid demand', () => {
  it.each([
    ['as the function says it', noKey('EIA_API_KEY')],
    // Before 2.1 the function said it with a calm 200, and a saved copy may still come back.
    ['as an older version said it', { error: 'unconfigured', series: [] }],
  ])('explains what is missing when there is no key, %s', async (_how, reply) => {
    stubNetwork([['/api/grid', reply]]);
    const result = await loadGrid();
    expect(result.unconfigured).toBe(true);
    renderGrid(result);
    expect(text('#gridBody')).toContain('needs a free key');
  });

  it('puts the hours in order and finds the highest one', async () => {
    stubNetwork([['/api/grid', { series: hours(48) }]]);
    const { series, latest, peak, stale } = await loadGrid();
    expect(series).toHaveLength(48);
    expect(latest).toBe(series.at(-1));
    expect(series[0].time).toBeLessThan(latest.time);
    expect(peak.gigawatts).toBe(Math.max(...series.map(({ gigawatts }) => gigawatts)));
    expect(stale).toBe(false);
  });

  it('calls the figures old once the source has stopped publishing', async () => {
    stubNetwork([['/api/grid', { series: hours(48, 9) }]]);
    const late = await loadGrid();
    expect(late.stale).toBe(true);
    renderGrid(late);
    expect(isAmber('.grid-latest')).toBe(true);
  });

  it('names the agency as its source, and the time zone with every hour that stands alone', async () => {
    stubNetwork([['/api/grid', { series: hours(48) }]]);
    renderGrid(await loadGrid());
    expect(text('#gridBody .panel-footnote')).toMatch(
      /^Source: U\.S\. Energy Information Administration\. /,
    );
    expect(text('.grid-latest')).toBe('Southwest Power Pool, hour ending 10:00 PM CST');
    expect(isAmber('.grid-latest')).toBe(false);
    expect(text('.grid-peak')).toMatch(/ GW, \w{3},\s\d+\s[AP]M\sCST$/);
  });

  it('draws a chart that can be read by keyboard, and a table with the same numbers', async () => {
    stubNetwork([['/api/grid', { series: hours(48) }]]);
    renderGrid(await loadGrid());
    const chart = document.querySelector('.grid-chart');
    expect(chart.querySelector('.grid-line').getAttribute('d')).not.toContain('NaN');
    expect(chart.getAttribute('aria-valuetext')).toBe('Tue 10 PM, 30.0 GW');
    chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(chart.getAttribute('aria-valuetext')).toBe('Tue 9 PM, 31.2 GW');
    expect(chart.querySelector('.grid-tip').hidden).toBe(false);
    chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(chart.getAttribute('aria-valuenow')).toBe('0');

    const rows = [...document.querySelectorAll('.grid-table tbody tr')];
    expect(rows).toHaveLength(48);
    expect(rows[1].textContent).toBe('Tue 9 PM31.2');
  });

  it('reads out the hour under the pointer, also next to hours that nobody reported', async () => {
    // Two days of hours, of which the twelve before the newest six are missing.
    const series = hours(48).filter((_, i) => i < 6 || i >= 18);
    stubNetwork([['/api/grid', { series }]]);
    renderGrid(await loadGrid());
    const chart = document.querySelector('.grid-chart');
    // 340 wide, with 30 to the left of the line and 10 to its right.
    chart.getBoundingClientRect = () => ({ left: 0, width: 340 });
    const pointAt = (part) => {
      const event = new Event('pointermove');
      event.clientX = 30 + part * 300;
      chart.dispatchEvent(event);
      return chart.getAttribute('aria-valuetext');
    };
    // The line is drawn by time: three hours from its end is three hours ago.
    expect(pointAt(44 / 47)).toBe('Tue 7 PM, 33.4 GW');
    expect(pointAt(1)).toBe('Tue 10 PM, 30.0 GW');
    expect(pointAt(0)).toMatch(/^Sun 11 PM, /);
  });

  it('keeps the last chart up when an update fails', async () => {
    stubNetwork([['/api/grid', { series: hours(48) }]]);
    renderGridError(null, await loadGrid());
    expect(text('.panel-problem')).toBe(
      'Grid demand could not be updated. This is from 10:00 PM CST.',
    );
    expect(document.querySelector('.grid-chart')).not.toBeNull();
    renderGridError(null, null);
    expect(text('#gridBody')).toContain('Grid demand could not be loaded.');
  });

  it.each([
    [28.4, 39.7],
    [31.9, 32.1],
    [0, 0.2],
    [40, 40],
  ])('labels the axis with a few round numbers around %s to %s', (low, high) => {
    const ticks = axisTicks(low, high);
    expect(ticks[0]).toBeLessThanOrEqual(low);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(high);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.length).toBeLessThanOrEqual(5);
  });

  it('marks noon and midnight in Arkansas, not in UTC', () => {
    const series = hours(48).map(({ time }) => ({ time: Date.parse(time) }));
    const marks = hourMarks(series).map(({ time }) => new Date(time).getUTCHours());
    expect(marks).toHaveLength(4);
    expect(new Set(marks)).toEqual(new Set([6, 18]));
  });
});
