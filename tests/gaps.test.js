/**
 * Tests for holes in the map. A square of radar that did not arrive looks just
 * like dry weather, so the page has to know about it, say so and ask again.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { watchGaps } from '../src/map/gaps.js';

const RADAR = 'radar-202612230505';
const OLDER = 'radar-202612230455';

/** Keeps layers and events the way the real map does, and draws nothing. */
function fakeMap() {
  const listeners = new Map();
  const visible = { visibility: 'visible' };
  const layers = [
    { id: 'background', type: 'background' },
    { id: 'base', source: 'base' },
    { id: OLDER, source: OLDER, layout: visible, paint: { 'raster-opacity': 0 } },
    { id: RADAR, source: RADAR, layout: visible, paint: { 'raster-opacity': 0.7 } },
    { id: 'road-major', source: 'labels', layout: { visibility: 'none' } },
  ];
  const labels = { url: 'https://example.test/labels', setUrl: vi.fn() };
  const map = {
    labels,
    /** Every change of visibility, in order. */
    changes: [],
    on: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    once: (type, listener) => {
      const first = (event) => {
        const others = listeners.get(type).filter((other) => other !== first);
        listeners.set(type, others);
        listener(event);
      };
      map.on(type, first);
    },
    fire: (type, event) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    triggerRepaint: vi.fn(),
    getStyle: () => ({ layers }),
    getLayer: (id) => layers.find((layer) => layer.id === id),
    getSource: (id) => (id === 'labels' ? labels : {}),
    setLayoutProperty: (id, name, value) => {
      map.changes.push(`${id} ${value}`);
      map.getLayer(id).layout = { [name]: value };
    },
  };
  return map;
}

let map;
let gaps;
let settled;

/** One square of a picture fails to arrive. */
function lose(sourceId) {
  const tile = { uses: 1, state: 'errored' };
  map.fire('error', { sourceId, tile, error: new Error('HTTP 503') });
  return tile;
}

beforeEach(() => {
  map = fakeMap();
  settled = vi.fn();
  gaps = watchGaps(map, settled);
});

describe('holes in the map', () => {
  it('knows which picture has one', () => {
    lose(RADAR);
    expect(gaps.has(RADAR)).toBe(true);
    expect(gaps.has(OLDER)).toBe(false);
    expect(gaps.has('base')).toBe(false);
  });

  it('forgets a square that came after all, or that is out of view', () => {
    const late = lose(RADAR);
    const outOfView = lose('base');
    late.state = 'loaded';
    outOfView.uses = 0;
    expect(gaps.has(RADAR)).toBe(false);
    expect(gaps.has('base')).toBe(false);
  });

  it('wakes the map after a failure, so that it notices when it is done', () => {
    lose(RADAR);
    expect(map.triggerRepaint).toHaveBeenCalled();
    map.fire('idle');
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('asks again by taking the picture away for one frame', () => {
    lose(RADAR);
    gaps.retry();
    expect(map.changes).toEqual([`${RADAR} none`]);
    map.fire('render');
    expect(map.changes).toEqual([`${RADAR} none`, `${RADAR} visible`]);
    map.fire('render');
    expect(map.changes).toHaveLength(2);
  });

  it('leaves a picture off that was switched off before the next frame came', () => {
    // In a tab that is out of sight, that frame can be minutes away.
    const isWanted = vi.fn(() => false);
    map = fakeMap();
    gaps = watchGaps(map, settled, isWanted);
    lose(RADAR);
    gaps.retry();
    map.fire('render');
    expect(isWanted).toHaveBeenCalledWith(RADAR);
    expect(map.changes).toEqual([`${RADAR} none`]);
  });

  it('counts as incomplete until the second answer is in', () => {
    const tile = lose(RADAR);
    gaps.retry();
    map.fire('render');
    tile.uses = 0;
    expect(gaps.has(RADAR)).toBe(true);
    map.fire('idle');
    expect(gaps.has(RADAR)).toBe(false);
  });

  it('leaves alone what is complete, and what is not on screen', () => {
    lose(OLDER);
    lose('labels');
    gaps.retry();
    expect(map.changes).toEqual([]);
    expect(gaps.has(OLDER)).toBe(true);
  });

  it('gives a server that keeps failing some peace, until somebody asks anew', () => {
    lose(RADAR);
    const count = () => map.changes.filter((change) => change === `${RADAR} none`).length;
    for (let n = 0; n < 12; n += 1) {
      gaps.retry();
      map.fire('render');
      map.fire('idle');
    }
    expect(count()).toBe(5);
    gaps.retry({ anew: true });
    expect(count()).toBe(6);
  });

  it('reads the description of the names again when that is what failed', () => {
    map.fire('error', { sourceId: 'labels', error: new Error('offline') });
    gaps.retry();
    expect(map.labels.setUrl).toHaveBeenCalledWith(map.labels.url);
    gaps.retry();
    expect(map.labels.setUrl).toHaveBeenCalledTimes(1);
  });

  it('takes an error that belongs to no picture calmly', () => {
    expect(() => map.fire('error', { error: new Error('something else') })).not.toThrow();
    expect(map.triggerRepaint).not.toHaveBeenCalled();
  });
});
