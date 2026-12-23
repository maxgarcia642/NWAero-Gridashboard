/**
 * Tests for the live view, the before-and-after slider and the image worker,
 * with a stand-in for the map itself. What matters here is that the time on
 * screen always belongs to the picture on screen.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as clouds from '../src/map/clouds.js';
import { createSwipe, linkMaps, nextPosition } from '../src/map/compare.js';
import { createLive, inBatches } from '../src/map/live.js';
import { aerialScene, createSceneLayers, sceneMinZoom } from '../src/map/scenes.js';
import { createTileClient } from '../src/map/tile-client.js';
import { STORM_NIGHT, stubNetwork } from './helpers.js';

vi.mock('maplibre-gl', () => ({ addProtocol: vi.fn() }));

const MINUTE = 60_000;
const NEWEST = STORM_NIGHT - 3 * MINUTE;

/** Remembers layers and their settings the way the real map does, and draws nothing. */
function fakeMap() {
  const layers = new Map();
  const sources = new Set(['base']);
  layers.set('base', { paint: {}, layout: {} });
  return {
    layers,
    addLayer: ({ id, paint = {}, layout = {} }) => layers.set(id, { paint, layout }),
    removeLayer: (id) => layers.delete(id),
    getLayer: (id) => layers.get(id),
    moveLayer: () => {},
    addSource: (id) => sources.add(id),
    removeSource: (id) => sources.delete(id),
    getSource: (id) => sources.has(id),
    isSourceLoaded: () => true,
    setPaintProperty: (id, name, value) => {
      layers.get(id).paint[name] = value;
    },
    setLayoutProperty: (id, name, value) => {
      layers.get(id).layout[name] = value;
    },
    on: (_event, listener) => queueMicrotask(listener),
    off: () => {},
    radarOnScreen: () =>
      [...layers]
        .filter(([id, { paint, layout }]) => {
          return id.startsWith('radar-') && paint['raster-opacity'] && layout.visibility !== 'none';
        })
        .map(([id]) => id),
  };
}

const radarAt = (time) => ['n0q_0.json', { meta: { valid: new Date(time).toISOString() } }];
const frames = (...minutesAgo) =>
  minutesAgo.map((n) => ({ time: STORM_NIGHT - n * MINUTE, url: `cloud-${n}` }));

let map;
let steps;
let live;
let list;
let load;

beforeEach(() => {
  map = fakeMap();
  steps = [];
  list = vi.spyOn(clouds, 'listCloudFrames').mockResolvedValue(frames(55, 45, 35));
  load = vi.spyOn(clouds, 'loadCloudFrame').mockImplementation(async () => ({ close() {} }));
  live = createLive(map, 'state-line', {
    onStep: (step) => steps.push(step),
    onPlaying: vi.fn(),
    onProgress: vi.fn(),
  });
  live.start();
});
afterEach(() => {
  live.player.pause();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the live view', () => {
  it('starts with the newest radar and clouds, and says when each was taken', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await expect(live.refresh()).resolves.toEqual({ radar: true, clouds: true, incomplete: false });
    expect(map.radarOnScreen()).toEqual(['radar-202612230505']);
    expect(steps.at(-1)).toMatchObject({
      radar: NEWEST,
      clouds: STORM_NIGHT - 35 * MINUTE,
      isNewest: true,
    });
    // The other frames of the loop wait until somebody wants them.
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('steps back past blank pictures, and gives the time of the one it shows', async () => {
    stubNetwork([radarAt(NEWEST)]);
    load.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('HTTP 500'));
    await live.refresh();
    expect(steps.at(-1).clouds).toBe(STORM_NIGHT - 55 * MINUTE);
  });

  it('shows radar alone when there are no clouds, and gives no time for them', async () => {
    stubNetwork([radarAt(NEWEST)]);
    load.mockRejectedValue(new Error('down'));
    await expect(live.refresh()).resolves.toEqual({
      radar: true,
      clouds: false,
      incomplete: false,
    });
    expect(steps.at(-1)).toMatchObject({ radar: NEWEST, clouds: null });
  });

  it('shows clouds alone when there is no radar', async () => {
    stubNetwork([]);
    await expect(live.refresh()).resolves.toEqual({
      radar: false,
      clouds: true,
      incomplete: false,
    });
    expect(steps.at(-1)).toMatchObject({ radar: null, clouds: STORM_NIGHT - 35 * MINUTE });
  });

  it('fails only when there is nothing to show', async () => {
    stubNetwork([]);
    list.mockResolvedValue([]);
    await expect(live.refresh()).rejects.toThrow();
  });

  it('does not take a list of pictures for a picture', async () => {
    // Without a network the times of the cloud pictures are worked out, but none arrives.
    stubNetwork([]);
    load.mockRejectedValue(new Error('offline'));
    await expect(live.refresh()).rejects.toThrow();
    expect(steps.at(-1)).toMatchObject({ radar: null, clouds: null });
    // The next try finds the network back.
    stubNetwork([radarAt(NEWEST)]);
    load.mockResolvedValue({ close() {} });
    await expect(live.refresh()).resolves.toEqual({ radar: true, clouds: true, incomplete: false });
    expect(steps.at(-1)).toMatchObject({ radar: NEWEST, clouds: STORM_NIGHT - 35 * MINUTE });
  });

  it('replaces the radar with a newer one and tidies up', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await live.refresh();
    stubNetwork([radarAt(NEWEST + 5 * MINUTE)]);
    await live.refresh();
    expect(map.radarOnScreen()).toEqual(['radar-202612230510']);
    expect([...map.layers.keys()].filter((id) => id.startsWith('radar-'))).toHaveLength(1);
    expect(steps.at(-1).radar).toBe(NEWEST + 5 * MINUTE);
  });

  it('gives up on an update that a newer one has replaced', async () => {
    stubNetwork([radarAt(NEWEST)]);
    const first = live.refresh();
    const second = live.refresh();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).resolves.toEqual({ radar: true, clouds: true, incomplete: false });
  });

  it('loads the loop once, however often it is asked, and shows one radar frame at a time', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await live.refresh();
    await Promise.all([live.prepare(), live.prepare(), live.prepare()]);
    expect(load).toHaveBeenCalledTimes(3);
    expect(steps.at(-1).count).toBe(13);
    for (const index of [0, 6, 12]) {
      live.player.seek(index);
      const { radar, isNewest } = steps.at(-1);
      expect(radar).toBe(NEWEST - (12 - index) * 10 * MINUTE);
      expect(isNewest).toBe(index === 12);
      expect(map.radarOnScreen()).toHaveLength(1);
    }
  });

  it('gives no time for a layer that is switched off', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await live.refresh();
    live.setLayer('radar', false);
    expect(map.radarOnScreen()).toEqual([]);
    expect(steps.at(-1)).toMatchObject({ radar: null, clouds: STORM_NIGHT - 35 * MINUTE });
    live.setLayer('radar', true);
    live.setLayer('clouds', false);
    expect(steps.at(-1)).toMatchObject({ radar: NEWEST, clouds: null });
  });

  it('leaves the screen to the photos when it stops', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await live.refresh();
    live.stop();
    expect(map.radarOnScreen()).toEqual([]);
    expect(map.layers.get('clouds').layout.visibility).toBe('none');
    expect(map.layers.get('base').paint['raster-brightness-max']).toBe(1);
  });

  it('does not touch the ground under the photos when an update comes in late', async () => {
    stubNetwork([radarAt(NEWEST)]);
    await live.refresh();
    const late = live.refresh();
    live.stop();
    const { paint } = map.layers.get('base');
    paint['raster-brightness-max'] = 'set for the photos';
    await late;
    expect(paint['raster-brightness-max']).toBe('set for the photos');
  });

  it('does its downloads a few at a time', async () => {
    let running = 0;
    let most = 0;
    const done = [];
    await inBatches([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      done.push(item);
    });
    expect(most).toBe(3);
    expect(done).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('dated photos', () => {
  it('turn the undated ground gray wherever one of them belongs', async () => {
    const scenes = createSceneLayers(map, 'state-line');
    const { paint } = map.layers.get('base');
    const scene = aerialScene(2025);
    await scenes.show(scene);
    expect(map.layers.get('aerial-2025')).toBeDefined();
    expect(paint['raster-saturation']).toEqual(['step', ['zoom'], 0, sceneMinZoom(scene), -1]);
    scenes.hide();
    expect(paint).toMatchObject({ 'raster-saturation': 0, 'raster-brightness-max': 1 });
  });
});

describe('before and after', () => {
  it('moves the handle by keyboard, within the picture', () => {
    expect(nextPosition(50, 'ArrowRight')).toBe(52);
    expect(nextPosition(1, 'ArrowLeft')).toBe(0);
    expect(nextPosition(95, 'PageUp')).toBe(100);
    expect(nextPosition(50, 'Home')).toBe(0);
    expect(nextPosition(50, 'End')).toBe(100);
    expect(nextPosition(50, 'Tab')).toBeNull();
  });

  it('cuts the newer picture at the handle and says how far it is', () => {
    const stage = document.createElement('div');
    const upper = document.createElement('div');
    stage.append(upper);
    const swipe = createSwipe(stage, upper, { label: 'Divider', valueText: (n) => `${n}% before` });
    const handle = stage.querySelector('[role="slider"]');
    expect(handle.getAttribute('aria-label')).toBe('Divider');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', cancelable: true }));
    expect(upper.style.clipPath).toBe('inset(0 0 0 60%)');
    expect(handle.getAttribute('aria-valuenow')).toBe('60');
    expect(handle.getAttribute('aria-valuetext')).toBe('60% before');
    swipe.remove();
    expect(stage.querySelector('[role="slider"]')).toBeNull();
    expect(upper.style.clipPath).toBe('');
  });

  it('keeps the two maps on the same place without chasing each other', () => {
    const makeMap = (zoom) => {
      const listeners = new Set();
      const view = { center: [0, 0], zoom, bearing: 0, pitch: 0 };
      return {
        view,
        on: (_event, listener) => listeners.add(listener),
        off: (_event, listener) => listeners.delete(listener),
        getCenter: () => view.center,
        getZoom: () => view.zoom,
        getBearing: () => view.bearing,
        getPitch: () => view.pitch,
        jumpTo: vi.fn((next) => {
          Object.assign(view, next);
          for (const listener of listeners) listener();
        }),
      };
    };
    const [a, b] = [makeMap(10), makeMap(3)];
    const separate = linkMaps(a, b);
    expect(b.view.zoom).toBe(10);
    a.jumpTo({ zoom: 12 });
    expect(b.view.zoom).toBe(12);
    expect(a.jumpTo).toHaveBeenCalledTimes(1);
    separate();
    a.jumpTo({ zoom: 5 });
    expect(b.view.zoom).toBe(12);
  });
});

describe('the image worker', () => {
  class FakeWorker {
    static all = [];
    sent = [];
    listeners = {};
    constructor() {
      FakeWorker.all.push(this);
    }
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    }
    postMessage(message) {
      this.sent.push(message);
    }
    terminate() {
      this.ended = true;
    }
  }

  beforeEach(() => {
    FakeWorker.all = [];
    vi.stubGlobal('Worker', FakeWorker);
  });

  it('hands each picture to the tile that asked for it', async () => {
    const client = createTileClient();
    const one = client.draw('tile 1', [], new AbortController().signal);
    const two = client.draw('tile 2', [], new AbortController().signal);
    const [worker] = FakeWorker.all;
    const [first, second] = worker.sent;
    worker.listeners.message({ data: { id: second.id, bitmap: 'picture 2' } });
    worker.listeners.message({ data: { id: first.id, error: 'HTTP 404' } });
    await expect(two).resolves.toBe('picture 2');
    await expect(one).rejects.toThrow('HTTP 404');
    expect(FakeWorker.all).toHaveLength(1);
  });

  it('stops work on tiles that have gone off screen', async () => {
    const client = createTileClient();
    const controller = new AbortController();
    const tile = client.draw('tile', [], controller.signal);
    controller.abort();
    await expect(tile).rejects.toMatchObject({ name: 'AbortError' });
    const [worker] = FakeWorker.all;
    expect(worker.sent.at(-1)).toEqual({ id: worker.sent[0].id, cancel: true });
    // A picture that arrives anyway is thrown away, not kept in memory.
    const close = vi.fn();
    worker.listeners.message({ data: { id: worker.sent[0].id, bitmap: { close } } });
    expect(close).toHaveBeenCalled();
  });

  it('starts afresh after a crash', async () => {
    const client = createTileClient();
    const tile = client.draw('tile', [], new AbortController().signal);
    FakeWorker.all[0].listeners.error({ message: 'out of memory' });
    await expect(tile).rejects.toThrow('out of memory');
    expect(FakeWorker.all[0].ended).toBe(true);
    client.draw('tile', [], new AbortController().signal);
    expect(FakeWorker.all).toHaveLength(2);
  });
});
