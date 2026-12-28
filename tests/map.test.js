/**
 * Tests for the parts of the map that decide what is drawn, where, and with
 * which date and time. Expected positions come from outside this project.
 */

import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CITIES, cityById } from '../src/core/config.js';
import en from '../src/i18n/en.js';
import {
  aerialMaxZoom,
  aerialTile,
  photoAt,
  photosForTile,
  quarterAt,
  quarterBounds,
  readAerialIndex,
  serviceTileUrl,
} from '../src/map/aerial.js';
import { createCloudLayer, solidAtZoom, strengthAtZoom } from '../src/map/cloud-layer.js';
import {
  guessNasaTimes,
  isBlank,
  listCloudFrames,
  nasaFrameUrl,
  nightAmount,
  noaaFrameUrl,
  parseNoaaTimes,
  REGION,
  REGION_UNIT,
} from '../src/map/clouds.js';
import aerialIndex from '../src/map/data/aerial-index.json';
import counties from '../src/map/data/counties.json';
import tornadoes from '../src/map/data/tornadoes-2024.json';
import {
  boundsOf,
  lonLatToTile,
  metresPerPixel,
  milesToGeometry,
  pointInGeometry,
  tileBounds,
  tileToLonLat,
  toUtm15,
} from '../src/map/geo.js';
import { describePlace, PLACE_LASTS, readPosition } from '../src/map/place.js';
import {
  newestRadar,
  RADAR_PROTOCOL,
  radarStamp,
  radarTile,
  radarTileUrl,
  radarTimes,
} from '../src/map/radar.js';
import { bestPass, buildSearch, groupPasses, passOn, passSources } from '../src/map/sentinel.js';
import { buildStyle, IMAGERY_TOP, isNameLayer, isWarningLayer } from '../src/map/style.js';
import { buildTimeline, createPlayer } from '../src/map/timeline.js';
import {
  countyShapes,
  kindOf,
  loadRegionWarnings,
  motionShapes,
  parseMotion,
  REGION_WARNINGS_URL,
  summarize,
  travel,
  warningShapes,
} from '../src/map/warnings.js';
import { readAlert } from '../src/panels/alerts.js';
import saved from './fixtures/alerts.json';
import { STORM_NIGHT, stubNetwork } from './helpers.js';

const MINUTE = 60_000;
const springdale = cityById('spr');
const rogers = cityById('rog');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('positions', () => {
  it('match a published UTM position', () => {
    // The CN Tower lies 1.612861 degrees east of its zone's middle, at 630084 m E,
    // 4833438 m N. The same offset from our zone's middle has to give the same metres.
    const { e, n } = toUtm15(-93 + 1.612861, 43.642567);
    expect(Math.abs(e - 630084)).toBeLessThan(1);
    expect(Math.abs(n - 4833438)).toBeLessThan(1);
  });

  it('match the true length of the meridian to a millimetre', () => {
    const e2 = (1 / 298.257223563) * (2 - 1 / 298.257223563);
    const steps = 20_000;
    const end = (36.2 * Math.PI) / 180;
    let length = 0;
    for (let i = 0; i < steps; i += 1) {
      const phi = ((i + 0.5) * end) / steps;
      length += (6378137 * (1 - e2)) / (1 - e2 * Math.sin(phi) ** 2) ** 1.5;
    }
    const { e, n } = toUtm15(-93, 36.2);
    expect(e).toBeCloseTo(500000, 6);
    expect(Math.abs(n - 0.9996 * length * (end / steps))).toBeLessThan(0.001);
  });

  it('survive the way to a tile and back', () => {
    const { x, y } = lonLatToTile(springdale.lon, springdale.lat, 14);
    const { lon, lat } = tileToLonLat(x, y, 14);
    expect(lon).toBeCloseTo(springdale.lon, 9);
    expect(lat).toBeCloseTo(springdale.lat, 9);
    const [west, south, east, north] = tileBounds(14, Math.floor(x), Math.floor(y));
    expect(west < lon && lon < east && south < lat && lat < north).toBe(true);
    expect(metresPerPixel(0, 0)).toBeCloseTo(40075016.69 / 256, 1);
  });

  it('know the inside of a shape from a hole in it', () => {
    const square = (r) => [
      [-r, -r],
      [r, -r],
      [r, r],
      [-r, r],
      [-r, -r],
    ];
    const ring = { type: 'Polygon', coordinates: [square(2), square(1)] };
    expect(pointInGeometry(1.5, 0, ring)).toBe(true);
    expect(pointInGeometry(0, 0, ring)).toBe(false);
    expect(milesToGeometry(0, 0, ring)).toBeCloseTo(69.055, 1);
    expect(milesToGeometry(1.5, 0, ring)).toBe(0);
    expect(milesToGeometry(0, 0, null)).toBeNull();
    const many = { type: 'MultiPolygon', coordinates: [ring.coordinates, [square(0.5)]] };
    expect(pointInGeometry(0, 0, many)).toBe(true);
    expect(boundsOf(many)).toEqual([-2, -2, 2, 2]);
  });
});

describe('radar', () => {
  const newest = Date.parse('2026-12-23T05:45:00Z');

  it('names frames in UTC, whatever the time zone here', () => {
    expect(radarStamp(newest)).toBe('202612230545');
    expect(radarTileUrl(newest)).toContain('USCOMP-N0Q-202612230545/{z}/{x}/{y}.png');
  });

  it('lists two hours, oldest first and ending with the newest', () => {
    const times = radarTimes(newest);
    expect(times).toHaveLength(13);
    expect(times.at(-1)).toBe(newest);
    expect(times[0]).toBe(newest - 120 * MINUTE);
  });

  it('asks for the newest frame and does not guess when the answer has no time', async () => {
    stubNetwork([['n0q_0.json', { meta: { valid: '2026-12-23T05:45:00Z' } }]]);
    await expect(newestRadar()).resolves.toEqual({ time: newest, incomplete: false });
    stubNetwork([['n0q_0.json', {}]]);
    await expect(newestRadar()).rejects.toThrow('did not say when');
  });

  it.each([
    ['147/147', false],
    ['144/147', false],
    [' 133 / 147 ', false], // A little over nine in ten.
    ['132/147', true],
    ['90/147', true],
    ['0/147', true],
  ])('reads %j radars in the picture as incomplete: %s', async (radar_quorum, incomplete) => {
    stubNetwork([['n0q_0.json', { meta: { valid: '2026-12-23T05:45:00Z', radar_quorum } }]]);
    await expect(newestRadar()).resolves.toEqual({ time: newest, incomplete });
  });

  it.each([undefined, null, '', 'most', '147', '0/0', 144])(
    'claims no gap when the count of radars is %j',
    async (radar_quorum) => {
      stubNetwork([['n0q_0.json', { meta: { valid: '2026-12-23T05:45:00Z', radar_quorum } }]]);
      await expect(newestRadar()).resolves.toEqual({ time: newest, incomplete: false });
    },
  );

  it('asks twice for a square, past the copy that a browser keeps of a failed answer', async () => {
    vi.useFakeTimers();
    const answers = [503, 200, 200, 503, 503, 200];
    const asked = [];
    vi.stubGlobal('fetch', async (address, { cache }) => {
      asked.push([address, cache]);
      return new Response('picture', { status: answers.shift() });
    });
    const address = 'https://example.test/USCOMP-N0Q-202612230545/6/15/25.png';
    const square = { url: address.replace('https', RADAR_PROTOCOL) };
    const load = (controller = new AbortController()) => {
      const tile = radarTile(square, controller);
      tile.catch(() => {});
      return tile;
    };
    const late = load();
    await vi.advanceTimersByTimeAsync(3000);
    expect((await late).data.byteLength).toBe(7);
    await load();
    expect(asked.map(([, cache]) => cache)).toEqual(['default', 'reload', 'default']);
    expect(asked.every(([url]) => url === address)).toBe(true);

    const never = load();
    await vi.advanceTimersByTimeAsync(3000);
    await expect(never).rejects.toThrow('HTTP 503');
    await load();
    expect(asked.map(([, cache]) => cache).slice(3)).toEqual(['default', 'reload', 'reload']);
  });

  it('does not ask again for a square that has left the screen', async () => {
    vi.useFakeTimers();
    const ask = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', ask);
    const controller = new AbortController();
    const tile = radarTile({ url: 'radar://example.test/6/15/26.png' }, controller);
    const outcome = expect(tile).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(3000);
    await outcome;
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('cloud pictures', () => {
  it('cover the region without stretching it', () => {
    const url = new URL(noaaFrameUrl(1));
    const [x0, y0, x1, y1] = url.searchParams.get('bbox').split(',').map(Number);
    const [width, height] = url.searchParams.get('size').split(',').map(Number);
    expect((x1 - x0) / (y1 - y0) / (width / height)).toBeCloseTo(1, 2);

    const nw = lonLatToTile(REGION[0], REGION[3], 0);
    const se = lonLatToTile(REGION[2], REGION[1], 0);
    [nw.x, nw.y, se.x, se.y].forEach((v, i) => {
      expect(REGION_UNIT[i]).toBeCloseTo(v, 9);
    });
  });

  it('come from NOAA in order, without repeats', async () => {
    const features = [30, 10, 20, 20, null].map((start_time) => ({ attributes: { start_time } }));
    expect(parseNoaaTimes({ features })).toEqual([10, 20, 30]);
    stubNetwork([['/query', { features }]]);
    const frames = await listCloudFrames();
    expect(frames.map(({ time }) => time)).toEqual([10, 20, 30]);
    expect(frames[2].url).toContain('time=30&');
  });

  it.each([
    ['is down', new Response('', { status: 503 })],
    ['lists nothing', { features: [] }],
    ['reports an error as if all were well', { error: { code: 500 } }],
  ])('come from NASA when NOAA %s', async (_why, reply) => {
    stubNetwork([['nesdis.noaa.gov', reply]]);
    const now = Date.parse('2026-12-23T05:47:00Z');
    const frames = await listCloudFrames({ now });
    expect(frames.at(-1).time).toBe(Date.parse('2026-12-23T05:10:00Z'));
    expect(frames.at(-1).url).toContain('TIME=2026-12-23T05:10:00Z');
  });

  it('are not looked for elsewhere once nobody wants them any more', async () => {
    const controller = new AbortController();
    controller.abort();
    stubNetwork([['nesdis.noaa.gov', new TypeError('Aborted')]]);
    await expect(listCloudFrames({ signal: controller.signal })).rejects.toThrow('Aborted');
  });

  it('ask NASA only for times it publishes', () => {
    const times = guessNasaTimes(Date.parse('2026-12-23T05:47:12Z'), 3);
    expect(times.map((time) => new Date(time).toISOString().slice(11, 16))).toEqual([
      '04:50',
      '05:00',
      '05:10',
    ]);
    expect(nasaFrameUrl(times[0])).toContain('LAYERS=GOES-East_ABI_GeoColor');
  });

  it('count as missing when they are black, but not when they are merely dark', () => {
    const picture = new Uint8ClampedArray(400).fill(4);
    expect(isBlank(picture)).toBe(true);
    picture[200] = 60;
    expect(isBlank(picture)).toBe(false);
  });

  it('follow the sun', () => {
    expect(nightAmount(Date.parse('2026-06-21T18:20:00Z'))).toBe(0);
    expect(nightAmount(Date.parse('2026-12-23T06:00:00Z'))).toBe(1);
    // Sunset on December 22 is at 5:05 PM: the sun is 0.8 degrees under the horizon.
    expect(nightAmount(Date.parse('2026-12-22T23:05:30Z'))).toBeCloseTo(0.48, 1);
  });

  it('give way to the photos on the way down', () => {
    expect([6, 8.6, 12].map(solidAtZoom)).toEqual([1, 0, 0]);
    expect([6, 9, 12, 16].map(strengthAtZoom)).toEqual([1, 1, 0, 0]);
  });

  it('are let go once they have left the loop, also while they wait to be drawn', () => {
    // With the clouds switched off the map never draws this layer, so they all wait.
    const picture = () => ({ close: vi.fn() });
    const [gone, kept, shown] = [picture(), picture(), picture()];
    const layer = createCloudLayer();
    layer.add(10, gone);
    layer.add(20, kept);
    layer.add(30, shown);
    layer.show(30);
    layer.keep([20]);
    expect(gone.close).toHaveBeenCalledOnce();
    expect(layer.has(10)).toBe(false);
    expect(kept.close).not.toHaveBeenCalled();
    expect(layer.has(20)).toBe(true);
    // The picture on screen stays until another one takes its place.
    expect(shown.close).not.toHaveBeenCalled();
    expect(layer.has(30)).toBe(true);
  });
});

describe('the timeline', () => {
  const at = (minutes) => STORM_NIGHT + minutes * MINUTE;

  it('pairs each radar frame with the newest earlier picture', () => {
    const steps = buildTimeline([at(0), at(10), at(20)], [at(15), at(-5), at(5)]);
    expect(steps.map(({ radar, cloud }) => [radar, cloud])).toEqual([
      [at(0), at(-5)],
      [at(10), at(5)],
      [at(20), at(15)],
    ]);
  });

  it('shows no clouds rather than clouds that are hours old', () => {
    expect(buildTimeline([at(0)], [at(-91)])[0].cloud).toBeNull();
    expect(buildTimeline([at(0)], [at(-90)])[0].cloud).toBe(at(-90));
  });

  it('still works with only one of the two', () => {
    expect(buildTimeline([], [at(10), at(0)])).toEqual([
      { time: at(0), radar: null, cloud: at(0) },
      { time: at(10), radar: null, cloud: at(10) },
    ]);
    expect(buildTimeline([at(0)], [])).toEqual([{ time: at(0), radar: at(0), cloud: null }]);
  });

  it('plays in a loop and rests on the newest frame', () => {
    vi.useFakeTimers();
    const shown = [];
    const onState = vi.fn();
    const player = createPlayer({ onShow: (i) => shown.push(i), onState, delay: 100, hold: 500 });
    player.play();
    expect(player.playing).toBe(false); // Nothing to play yet.

    player.resize(3);
    expect(shown).toEqual([2]);
    player.play();
    vi.advanceTimersByTime(200);
    expect(shown).toEqual([2, 0, 1, 2]);
    vi.advanceTimersByTime(499);
    expect(shown).toHaveLength(4);
    vi.advanceTimersByTime(1);
    expect(shown.at(-1)).toBe(0);

    player.seek(1);
    vi.advanceTimersByTime(5000);
    expect(shown.at(-1)).toBe(1);
    expect(onState.mock.calls).toEqual([[true], [false]]);
  });

  it('stays on the newest frame when more arrive, but not if an older one was picked', () => {
    const player = createPlayer({ onShow: () => {} });
    player.resize(1);
    player.resize(13);
    expect(player.index).toBe(12);
    player.seek(4);
    player.resize(13);
    expect(player.index).toBe(4);
    player.seek(99);
    expect(player.index).toBe(12);
  });
});

describe('warnings on the map', () => {
  const label = (event, end) => `${event}|${end}`;
  const shapes = warningShapes(saved.features, label, STORM_NIGHT);

  it('are drawn as issued, with the most dangerous on top', () => {
    expect(shapes.map(({ properties }) => properties.kind)).toEqual([
      'storm',
      'storm',
      'tornado',
      'tornado',
    ]);
    const source = saved.features.find((f) => f.properties.id === shapes[3].properties.id);
    expect(shapes[3].geometry).toBe(source.geometry);
  });

  it('disappear when their time is up, and drills and tests are never shown', () => {
    const later = warningShapes(saved.features, label, STORM_NIGHT + 10 * MINUTE);
    expect(later).toHaveLength(2);
    // The same rule as the alert list, so the two never disagree.
    for (const status of ['Test', 'Exercise', 'System', 'Draft']) {
      const practice = structuredClone(saved.features[1]);
      practice.properties.status = status;
      expect(warningShapes([practice], label, STORM_NIGHT)).toHaveLength(0);
    }
    const unmarked = structuredClone(saved.features[1]);
    delete unmarked.properties.status;
    expect(warningShapes([unmarked], label, STORM_NIGHT)).toHaveLength(1);
  });

  it('are not drawn once the weather service has cancelled or replaced them', () => {
    // It lists such a message until the old end time, marked as past or with a code that says so.
    const cancelled = structuredClone(saved.features[1]);
    cancelled.properties.urgency = 'Past';
    const replaced = structuredClone(saved.features[1]);
    replaced.properties.parameters.VTEC = ['/O.UPG.KTSA.TO.W.0085.261223T0505Z-261223T0545Z/'];
    expect(warningShapes([cancelled, replaced], label, STORM_NIGHT)).toHaveLength(0);
    // Its storm gets no line of travel either.
    expect(motionShapes([cancelled, replaced], () => 'x', STORM_NIGHT)).toEqual([]);
    expect(warningShapes([saved.features[1]], label, STORM_NIGHT)).toHaveLength(1);
    expect(motionShapes([saved.features[1]], () => 'x', STORM_NIGHT)).toHaveLength(4);
    // A message with a second code, for a warning that goes on, is still drawn.
    const both = structuredClone(saved.features[1]);
    both.properties.parameters.VTEC = [
      '/O.UPG.KTSA.SV.W.0437.000000T0000Z-261223T0545Z/',
      '/O.NEW.KTSA.TO.W.0085.261223T0505Z-261223T0545Z/',
    ];
    expect(warningShapes([both], label, STORM_NIGHT)).toHaveLength(1);
    expect(motionShapes([both], () => 'x', STORM_NIGHT)).toHaveLength(4);
  });

  it('carry the office, the time and the weather service’s own page, for the popup and the list', () => {
    const warning = structuredClone(saved.features[1]);
    Object.assign(warning.properties, {
      senderName: 'NWS Tulsa OK',
      sent: '2026-12-23T04:52:00Z',
    });
    warning.properties.parameters.AWIPSidentifier = ['TORTSA'];
    const [named, bare] = warningShapes([warning, saved.features[1]], label, STORM_NIGHT);
    expect(named.properties).toMatchObject({
      area: warning.properties.areaDesc,
      office: 'NWS Tulsa OK',
      sent: Date.parse('2026-12-23T04:52:00Z'),
      link: 'https://forecast.weather.gov/wwamap/wwatxtget.php?cwa=tsa&wwa=tornado+warning',
    });
    // A warning elsewhere on the map is not Tulsa's, so it leads to the front page.
    expect(bare.properties).toMatchObject({
      office: null,
      sent: null,
      link: 'https://www.weather.gov/',
    });
  });

  it('pass the same on for a county outline', () => {
    const watch = structuredClone(saved.features.find((f) => !f.geometry));
    Object.assign(watch.properties, { senderName: 'NWS Tulsa OK', sent: '2026-12-23T03:10:00Z' });
    const [outline] = countyShapes([readAlert(watch, springdale)], counties, label, STORM_NIGHT);
    expect(outline.properties).toMatchObject({
      area: watch.properties.areaDesc,
      office: 'NWS Tulsa OK',
      sent: Date.parse('2026-12-23T03:10:00Z'),
      link: 'https://www.weather.gov/tsa/',
    });
  });

  it('say which of them hold a city', () => {
    const { counts, total, here } = summarize(shapes, rogers);
    expect(counts).toEqual({ tornado: 2, storm: 2, flood: 0, other: 0 });
    expect(total).toBe(4);
    expect(here).toHaveLength(3);
    expect(summarize(shapes, springdale).here).toHaveLength(1);
  });

  it('do not count a flood advisory as a flash flood warning', () => {
    const advisory = structuredClone(saved.features[1]);
    advisory.properties.event = 'Flood Advisory';
    const [shape] = warningShapes([advisory], label, STORM_NIGHT);
    const { counts, total, here } = summarize([shape], rogers);
    expect(total).toBe(0);
    expect(counts.flood).toBe(0);
    // It still matters to a city that lies in it.
    expect(here).toEqual([shape]);
  });

  it('outline whole counties for alerts without a shape, and name each only once', () => {
    const alerts = saved.features.map((feature) => readAlert(feature, springdale));
    const outlines = countyShapes(alerts, counties, label, STORM_NIGHT);
    expect(outlines).toHaveLength(4);
    expect(outlines.every(({ properties: p }) => p.event === 'Tornado Watch' && !p.exact)).toBe(
      true,
    );
    expect(outlines.filter(({ properties }) => properties.named)).toHaveLength(1);
    // Where a drawn warning and a county overlap, a click opens the warning.
    expect(outlines[0].properties.order).toBeGreaterThan(shapes[0].properties.order);
  });

  it('show the most serious alert where a county has several', () => {
    const alert = { shape: null, end: null, codes: ['ARC007'] };
    const outlines = countyShapes(
      [
        { ...alert, id: 'a', event: 'Wind Advisory', rank: 43 },
        { ...alert, id: 'b', event: 'Tornado Watch', rank: 20 },
      ],
      counties,
      label,
    );
    expect(outlines.map(({ properties }) => properties.id)).toEqual(['b']);
  });

  it('give every kind of event a colour of its own', () => {
    const events = ['Tornado Warning', 'Severe Thunderstorm Watch', 'Flood Warning', 'Ice Storm'];
    expect(events.map((event) => kindOf(event).kind)).toEqual([
      'tornado',
      'storm',
      'flood',
      'other',
    ]);
    expect(new Set(events.map((event) => kindOf(event).color)).size).toBe(4);
  });

  it('are never an old copy from the service worker', async () => {
    const headers = { 'X-NWAero-Saved': '1' };
    stubNetwork([['alerts/active', Response.json(saved, { headers })]]);
    await expect(loadRegionWarnings()).rejects.toThrow('old copy');
    const requests = stubNetwork([['alerts/active', saved]]);
    await expect(loadRegionWarnings()).resolves.toHaveLength(5);
    expect(requests[0].url).toBe(REGION_WARNINGS_URL);
    expect(REGION_WARNINGS_URL).toContain('Tornado%20Warning');
  });

  it('are never read from a broken answer as "no warnings"', async () => {
    stubNetwork([['alerts/active', { title: 'maintenance' }]]);
    await expect(loadRegionWarnings()).rejects.toThrow('missing');
  });
});

describe('the reader’s own position', () => {
  const label = (event, end) => `${event} until ${end}`;
  const shapes = warningShapes(saved.features, label, STORM_NIGHT);
  const littleRock = { lon: -92.29, lat: 34.75 };
  /** A fix as a phone gives it: a few yards, and taken just now. */
  const at = ({ lon, lat }, more = {}) => ({ lon, lat, miles: 0.01, at: STORM_NIGHT, ...more });
  const describe_ = (place, total = shapes.length) =>
    describePlace(place, shapes, total, STORM_NIGHT);

  it('is read from the browser with how sure it is, and when', () => {
    const coords = { longitude: -94.12, latitude: 36.33, accuracy: 1609.344 };
    expect(readPosition({ coords }, STORM_NIGHT)).toEqual({
      lon: -94.12,
      lat: 36.33,
      miles: 1,
      at: STORM_NIGHT,
    });
  });

  it('names the warnings that hold it', () => {
    const inside = summarize(shapes, rogers).here.map(({ properties }) => properties.label);
    expect(inside).toHaveLength(3);
    expect(describe_(at(rogers))).toBe(`Your location is inside: ${inside.join('; ')}.`);
  });

  it('says so when it is in none of them, but only while there is one to compare with', () => {
    expect(describe_(at(littleRock))).toBe(en['map.youOutside']);
    expect(describePlace(at(littleRock), [], 0, STORM_NIGHT)).toBe('');
  });

  it('warns that a rough position can lie on the wrong side of an edge', () => {
    expect(describe_(at(rogers, { miles: 3.21 }))).toMatch(
      /\. Your browser knows where you are only to within 3\.2 mi, so check the alert list too\.$/,
    );
    expect(describe_(at(littleRock, { miles: 24.6 }))).toBe(
      `${en['map.youOutside']} Your browser knows where you are only to within 25 mi, so check the alert list too.`,
    );
    // A phone's own fix needs no such warning.
    expect(describe_(at(rogers, { miles: 0.49 }))).not.toContain('only to within');
  });

  it('says nothing about a position that is over ten minutes old, or about none', () => {
    expect(describe_(null)).toBe('');
    expect(describe_(at(rogers, { at: STORM_NIGHT - PLACE_LASTS - 1 }))).toBe('');
    expect(describe_(at(rogers, { at: STORM_NIGHT - PLACE_LASTS }))).not.toBe('');
  });

  it('does not compare a position that is off the map', () => {
    expect(describe_({ beyond: true, at: STORM_NIGHT })).toBe(en['map.youBeyond']);
  });
});

describe('storm motion', () => {
  const [, tornado] = saved.features;

  it('points where the storm is going, not where it comes from', () => {
    const text = tornado.properties.parameters.eventMotionDescription[0];
    expect(text).toContain('223DEG...44KT');
    const motion = parseMotion(text);
    expect(motion).toMatchObject({ heading: 43, points: [[-94.07, 36.31]] });
    expect(motion.mph).toBeCloseTo(50.6, 1);
    expect(motion.time).toBe(Date.parse('2026-12-23T05:04:00Z'));
  });

  it.each([null, '', 'storm', '2026-12-23T05:04:00-00:00...storm...DEG...KT...'])(
    'is left out when the text is %s',
    (text) => {
      expect(parseMotion(text)).toBeNull();
    },
  );

  it('covers the right distance', () => {
    const [lon, lat] = travel([-94, 36], 0, 69.055);
    expect(lon).toBeCloseTo(-94, 9);
    expect(lat).toBeCloseTo(37, 9);
    expect(travel([-94, 36], 90, 10)[0]).toBeGreaterThan(-94);
  });

  it('draws one line with three stops, and labels only the last', () => {
    const drawn = motionShapes([tornado], ({ heading }) => `to ${heading}`, STORM_NIGHT);
    expect(drawn.map(({ properties }) => properties.step)).toEqual([-1, 0, 1, 2]);
    expect(drawn.filter(({ properties }) => properties.label)).toHaveLength(1);
    expect(drawn[3].properties.label).toBe('to 43');
    expect(drawn[0].geometry.coordinates).toHaveLength(3);
  });

  it('draws only the two ends of a long line of storms, and nothing that has ended', () => {
    const line = saved.features.find((f) => f.properties.parameters.VTEC[0].includes('SV.W.0438'));
    expect(
      parseMotion(line.properties.parameters.eventMotionDescription[0]).points.length,
    ).toBeGreaterThan(2);
    expect(motionShapes([line], () => 'x', STORM_NIGHT)).toHaveLength(8);
    expect(motionShapes(saved.features, () => 'x', STORM_NIGHT + 60 * MINUTE)).toHaveLength(0);
  });

  it('draws nothing for the storm of a drill, which the list leaves out as well', () => {
    const drill = structuredClone(tornado);
    drill.properties.status = 'Exercise';
    expect(motionShapes([drill], () => 'x', STORM_NIGHT)).toEqual([]);
    // A message that does not say what it is counts as real.
    delete drill.properties.status;
    expect(motionShapes([drill], () => 'x', STORM_NIGHT)).toHaveLength(4);
  });
});

describe('aerial photos', () => {
  const years = readAerialIndex(aerialIndex);

  it('are found by map sheet', () => {
    expect(quarterAt(springdale.lon, springdale.lat)).toBe('3609455se');
    expect(quarterBounds('3609455se')).toEqual([-94.1875, 36.125, -94.125, 36.1875]);
    for (const { photos } of years.values()) {
      for (const code of photos.keys()) {
        const [west, south, east, north] = quarterBounds(code);
        expect(quarterAt((west + east) / 2, (south + north) / 2)).toBe(code);
      }
    }
  });

  it('cover all of Benton and Washington counties in every year', () => {
    const missing = [];
    for (const { geometry, properties } of counties.features) {
      if (!['Benton', 'Washington'].includes(properties.name)) continue;
      const [west, south, east, north] = boundsOf(geometry);
      for (let lon = west; lon < east; lon += 0.02) {
        for (let lat = south; lat < north; lat += 0.02) {
          if (!pointInGeometry(lon, lat, geometry)) continue;
          for (const year of years.keys()) {
            if (!photoAt(years, year, lon, lat)) missing.push(`${year} ${quarterAt(lon, lat)}`);
          }
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it('carry the day they were taken, not the day the file was made', () => {
    const photo = photoAt(years, 2023, springdale.lon, springdale.lat);
    expect(photo.takenAt.getUTCFullYear()).toBe(2023);
    expect(photo.url).toMatch(/^https:\/\/naipeuwest\..+\/2023\/.+_\d{8}_\d{8}\.tif$/);
    expect(photoAt(years, 2023, -90, 36)).toBeNull();
    expect(photoAt(years, 1999, springdale.lon, springdale.lat)).toBeNull();
  });

  // Copied from Microsoft's catalogue. With a wrong name, every tile takes the slow route.
  it.each([
    [2010, '1_20100622', '1_20100622'],
    [2015, '1_20150902_20151221', '1_20150902'],
    [2019, '060_20190719_20191126', '060_20190719'],
    [2023, '030_20230930_20240104', '030_20230930_20240104'],
    [2025, '060_20250711', '060_20250711'],
  ])('of %s go by the names their hosts use', (year, inCatalogue, inFile) => {
    const { id, url } = years.get(year).photos.get('3609447nw');
    expect(id).toBe(`ar_m_3609447_nw_15_${inCatalogue}`);
    expect(url).toMatch(
      new RegExp(`/${year}/ar_\\d+cm_${year}/36094/m_3609447_nw_15_${inFile}\\.tif$`),
    );
  });

  it.each([13, 14, 16])('fill every pixel of a zoom %s tile exactly once', (z) => {
    const { x, y } = lonLatToTile(springdale.lon, springdale.lat, z);
    const tile = { z, x: Math.floor(x), y: Math.floor(y), size: 256 };
    const photos = photosForTile(years, 2025, tile);
    expect(photos.length).toBeLessThanOrEqual(4);
    const drawn = new Uint8Array(256 * 256);
    for (const { clip } of photos) {
      for (let row = clip[1]; row < clip[3]; row += 1) {
        for (let col = clip[0]; col < clip[2]; col += 1) drawn[row * 256 + col] += 1;
      }
    }
    expect(drawn.every((times) => times === 1)).toBe(true);
  });

  it('are read from the original files when the tile service fails', async () => {
    const { x, y } = lonLatToTile(springdale.lon, springdale.lat, 16);
    const tile = { z: 16, x: Math.floor(x), y: Math.floor(y), size: 512 };
    const { signal } = new AbortController();
    const requests = stubNetwork([['planetarycomputer', new Response('', { status: 500 })]]);
    const fromFiles = vi.fn(async () => 'picture');
    await expect(aerialTile(years, 2025, tile, signal, fromFiles)).resolves.toBe('picture');
    const [photo] = photosForTile(years, 2025, tile);
    expect(requests[0].url).toBe(serviceTileUrl(photo, tile));
    expect(requests[0].url).toContain(`/16/${tile.x}/${tile.y}@2x.jpg`);
    expect(fromFiles.mock.calls[0][1][0]).toEqual({ url: photo.url, clip: photo.clip });

    const ocean = { z: 16, x: 0, y: 0, size: 256 };
    await expect(aerialTile(years, 2025, ocean, signal, fromFiles)).resolves.toBeNull();
    expect(fromFiles).toHaveBeenCalledTimes(1);
  });

  it('give back the memory of the photos that did come when another one fails', async () => {
    const { x, y } = lonLatToTile(springdale.lon, springdale.lat, 14);
    const tile = { z: 14, x: Math.floor(x), y: Math.floor(y), size: 256 };
    const photos = photosForTile(years, 2025, tile);
    expect(photos).toHaveLength(4);
    // The second photo fails. The third comes only after the tile has gone the other way.
    let sendLate;
    const late = new Promise((resolve) => {
      sendLate = resolve;
    });
    stubNetwork([
      [photos[1].id, () => new Response('', { status: 502 })],
      [photos[2].id, () => late],
      ['planetarycomputer', () => new Response('a picture')],
    ]);
    const pictures = [];
    vi.stubGlobal('createImageBitmap', async () => {
      const picture = { close: vi.fn() };
      pictures.push(picture);
      return picture;
    });
    const { signal } = new AbortController();
    const fromFiles = vi.fn(async () => 'from the files');
    await expect(aerialTile(years, 2025, tile, signal, fromFiles)).resolves.toBe('from the files');
    sendLate(new Response('a picture'));
    await vi.waitFor(() => {
      expect(pictures).toHaveLength(3);
      for (const picture of pictures) expect(picture.close).toHaveBeenCalledTimes(1);
    });
  });

  it('are not enlarged past what the camera saw', () => {
    expect([0.3, 0.6, 1].map(aerialMaxZoom)).toEqual([19, 18, 17]);
    // At each limit one pixel of the map is no smaller than about half a pixel of the photo.
    for (const metres of [0.3, 0.6, 1]) {
      expect(metresPerPixel(aerialMaxZoom(metres), 36.2)).toBeGreaterThan(metres * 0.45);
    }
  });
});

describe('satellite passes', () => {
  const scene = (square, day, cloud, part = 0, time = '17:03:41') => ({
    id: `S2B_${square}_${day.replaceAll('-', '')}_${part}_L2A`,
    properties: {
      datetime: `${day}T${time}.000000Z`,
      platform: 'sentinel-2b',
      'eo:cloud_cover': cloud,
    },
    assets: { visual: { href: `https://files.test/${square}-${day}-${part}.tif` } },
  });
  const whole = (day, cloud) =>
    ['15SUA', '15SVA', '15SUV', '15SVV'].map((square) => scene(square, day, cloud));

  it('put the scenes of one crossing back together, newest crossing first', () => {
    const passes = groupPasses([
      ...whole('2026-12-10', 5),
      ...whole('2026-12-15', 60),
      scene('15SUA', '2026-12-15', 60, 1, '17:03:26'), // One square cut in two.
      scene('14SQJ', '2026-12-15', 0), // Not our area.
      { ...scene('15SUA', '2026-12-18', 0), assets: {} }, // No picture in it.
    ]);
    expect(passes.map((pass) => [pass.scenes.length, pass.squares, pass.cloud])).toEqual([
      [5, 4, 60],
      [4, 4, 5],
    ]);
    expect(passes[0].takenAt.toISOString()).toBe('2026-12-15T17:03:26.000Z');
  });

  it('prefer a clear and complete picture over a newer cloudy or partial one', () => {
    const passes = groupPasses([
      scene('15SUA', '2026-12-20', 0),
      ...whole('2026-12-15', 60),
      ...whole('2026-12-10', 5),
      ...whole('2026-12-05', 1),
    ]);
    expect(bestPass(passes).takenAt.toISOString()).toContain('2026-12-10');
    expect(bestPass(passes.slice(0, 2)).takenAt.toISOString()).toContain('2026-12-15');
    expect(bestPass([])).toBeNull();
  });

  it('lay down the clearest scene first', () => {
    const [pass] = groupPasses([scene('15SUA', '2026-12-10', 40), scene('15SVA', '2026-12-10', 2)]);
    expect(passSources(pass)).toEqual([
      { url: 'https://files.test/15SVA-2026-12-10-0.tif', nodata: true },
      { url: 'https://files.test/15SUA-2026-12-10-0.tif', nodata: true },
    ]);
  });

  it('can be found again by date', async () => {
    const requests = stubNetwork([['/search', { features: whole('2024-05-10', 3) }]]);
    expect((await passOn('2024-05-10')).squares).toBe(4);
    const body = JSON.parse(requests[0].options.body);
    expect(body.datetime).toBe('2024-05-10T00:00:00Z/2024-05-10T23:59:59Z');
    expect(body).toEqual(
      buildSearch({
        from: new Date('2024-05-10T00:00:00Z'),
        to: new Date('2024-05-10T23:59:59Z'),
        limit: 20,
      }),
    );
    stubNetwork([['/search', { features: [] }]]);
    await expect(passOn('2024-05-11')).rejects.toThrow('2024-05-11');
  });
});

describe('the map style', () => {
  it.each(['en', 'es'])('is valid in %s', (lang) => {
    expect(validateStyleMin(buildStyle({ lang, counties }))).toEqual([]);
  });

  it('keeps pictures under the lines, and names and warnings on top', () => {
    const ids = buildStyle({ counties }).layers.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 3)).toEqual(['background', 'base', IMAGERY_TOP]);
    expect(ids.indexOf('warning-line')).toBeGreaterThan(ids.indexOf('road-line'));
    expect(ids.indexOf('warning-name')).toBeGreaterThan(ids.indexOf('names-city'));
    expect(ids.filter((id) => isNameLayer(id) && isWarningLayer(id))).toEqual([]);
    expect(ids.filter(isWarningLayer)).toContain('zone-line');
  });

  it('has the four counties the alerts are asked for, with their cities in them', () => {
    const codes = counties.features.map(({ properties }) => properties.code).sort();
    expect(codes).toEqual(['ARC007', 'ARC015', 'ARC087', 'ARC143']);
    for (const city of CITIES) {
      const home = counties.features.find(({ properties }) => properties.code === city.county);
      expect(pointInGeometry(city.lon, city.lat, home.geometry)).toBe(true);
    }
  });

  it('has the tornadoes of May 26, 2024 as the weather service surveyed them', () => {
    const tracks = tornadoes.features.map(({ properties }) => properties).filter((p) => p.miles);
    const strongest = tracks.find(({ ef }) => ef === 'EF3');
    expect(strongest).toMatchObject({ miles: 7.9, yards: 3200, mph: 155 });
    expect(tracks.map(({ ef }) => ef).sort()).toEqual([
      'EF1',
      'EF1',
      'EF1',
      'EF2',
      'EF2',
      'EF2',
      'EF3',
    ]);
    for (const { start, end } of tracks) {
      expect(new Date(start).toISOString()).toContain('2024-05-26');
      expect(end).toBeGreaterThan(start);
    }
  });
});
