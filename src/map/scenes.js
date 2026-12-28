/**
 * A "scene" is the ground on one date: either a year of USDA aerial photos or
 * one pass of the Sentinel-2 satellite. This file teaches the map to draw both
 * and to switch between them without flashing.
 */

import { addProtocol } from 'maplibre-gl';
import { AERIAL_MIN_ZOOM, aerialMaxZoom, aerialTile, photoAt, readAerialIndex } from './aerial.js';
import aerialIndex from './data/aerial-index.json';
import { HOME_BOUNDS, passSources, SENTINEL_MAX_ZOOM, SENTINEL_MIN_ZOOM } from './sentinel.js';
import { createTileClient } from './tile-client.js';

const years = readAerialIndex(aerialIndex);
const passes = new Map();
const files = createTileClient();
const TILE_PIXELS = globalThis.devicePixelRatio > 1.25 ? 512 : 256;

/** Newest first. */
export const AERIAL_YEARS = [...years.keys()].sort((a, b) => b - a);
export const canReadFiles = files.supported;

const blank = () => createImageBitmap(new ImageData(1, 1));

function tileFrom(url) {
  const [, scene, z, x, y] = /^[a-z0-9]+:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(url) ?? [];
  return { scene, tile: { z: Number(z), x: Number(x), y: Number(y), size: TILE_PIXELS } };
}

let registered = false;
export function registerSceneTiles() {
  if (registered) return;
  registered = true;
  addProtocol('aerial', async ({ url }, { signal }) => {
    const { scene, tile } = tileFrom(url);
    const picture = await aerialTile(years, Number(scene), tile, signal, files.draw);
    return { data: picture ?? (await blank()) };
  });
  addProtocol('pass', async ({ url }, { signal }) => {
    const { scene, tile } = tileFrom(url);
    return { data: await files.draw(tile, passSources(passes.get(scene)), signal) };
  });
}

export const aerialScene = (year) => ({ kind: 'aerial', id: `aerial-${year}`, year });
export function passScene(pass) {
  passes.set(pass.id, pass);
  return { kind: 'pass', id: `pass-${pass.id}`, pass };
}

/** When the ground at a point was photographed, and how sharply. Null where it was not. */
export function sceneInfo(scene, lon, lat) {
  if (scene.kind === 'pass') return { takenAt: scene.pass.takenAt, metres: 10 };
  const photo = photoAt(years, scene.year, lon, lat);
  return photo && { takenAt: photo.takenAt, metres: years.get(scene.year).metres };
}

/** Below this zoom the scene has nothing to draw and the base imagery shows instead. */
export function sceneMinZoom(scene) {
  // The map asks for tiles one level deeper than its own zoom.
  return (scene.kind === 'pass' ? SENTINEL_MIN_ZOOM : AERIAL_MIN_ZOOM) - 1;
}

function sceneSource(scene) {
  if (scene.kind === 'pass') {
    return {
      type: 'raster',
      tiles: [`pass://${scene.pass.id}/{z}/{x}/{y}`],
      tileSize: 256,
      minzoom: SENTINEL_MIN_ZOOM,
      maxzoom: SENTINEL_MAX_ZOOM,
      bounds: [-95.3, 35.1, -92.7, 37.05],
    };
  }
  return {
    type: 'raster',
    tiles: [`aerial://${scene.year}/{z}/{x}/{y}`],
    tileSize: 256,
    minzoom: AERIAL_MIN_ZOOM,
    maxzoom: aerialMaxZoom(years.get(scene.year).metres),
    bounds: [
      HOME_BOUNDS[0] - 0.06,
      HOME_BOUNDS[1] - 0.06,
      HOME_BOUNDS[2] + 0.06,
      HOME_BOUNDS[3] + 0.06,
    ],
  };
}

/**
 * Says whether a source got everything the screen needs. True once each square
 * of it has either come or failed. False when that will not be seen here: the
 * source or the map is gone, or the patience has run out.
 *
 * @param {number} [patience] how long to wait, in milliseconds. Infinity waits as long as it takes.
 */
export function whenLoaded(map, source, patience = 8000) {
  return new Promise((resolve) => {
    let timer = 0;
    const finish = (loaded) => {
      clearTimeout(timer);
      map.off('sourcedata', check);
      map.off('idle', check);
      map.off('remove', giveUp);
      resolve(loaded);
    };
    const giveUp = () => finish(false);
    const check = () => {
      if (!map.getSource(source)) finish(false);
      else if (map.isSourceLoaded(source)) finish(true);
    };
    // A timer that is given Infinity rings at once, so waiting without a limit sets none.
    if (Number.isFinite(patience)) timer = setTimeout(giveUp, patience);
    map.on('sourcedata', check);
    map.on('idle', check);
    // A map that has been taken away reports nothing more, and must not be drawn on.
    map.on('remove', giveUp);
  });
}

/**
 * Turns the undated ground gray from a zoom level on, or back to normal for null.
 *
 * Dated photos lie on top of it. Where one is missing, the ground would look just
 * as convincing and pass for a photo from that day. In gray it cannot.
 */
export function grayGround(map, zoom) {
  const from = (normal, gray) => (zoom === null ? normal : ['step', ['zoom'], normal, zoom, gray]);
  map.setPaintProperty('base', 'raster-saturation', from(0, -1));
  map.setPaintProperty('base', 'raster-brightness-max', from(1, 0.6));
}

const KEEP = 3;

/** Draws one scene at a time, leaving the old one up until the new one is ready. */
export function createSceneLayers(map, before) {
  let current = null;
  let recent = [];
  /** The scene that was asked for and has not come yet. The one before it is still up. */
  let awaited = null;
  /** The layers switched on here. The map may hide one for a moment to fetch what is missing. */
  const on = new Set();

  const setVisible = (id, visible) => {
    if (visible) on.add(id);
    else on.delete(id);
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  };

  const layers = {
    get current() {
      return current;
    },
    /** True while the picture on screen is still the one from before. */
    get loading() {
      return awaited !== null;
    },
    async show(scene) {
      if (current?.id === scene.id) return;
      current = scene;
      awaited = scene.id;
      recent = [scene.id, ...recent.filter((id) => id !== scene.id)];
      grayGround(map, sceneMinZoom(scene));
      if (map.getLayer(scene.id)) {
        setVisible(scene.id, true);
        map.moveLayer(scene.id, before);
      } else {
        map.addSource(scene.id, sceneSource(scene));
        map.addLayer(
          {
            id: scene.id,
            type: 'raster',
            source: scene.id,
            paint: { 'raster-fade-duration': 200 },
          },
          before,
        );
        on.add(scene.id);
      }
      // However long it takes. Until then the photo before stays up and the
      // label says that this one is loading. Giving up after a while would put
      // the new date on a picture that is not there. Squares that fail count
      // as settled, and are reported as gaps.
      const came = await whenLoaded(map, scene.id, Number.POSITIVE_INFINITY);
      // The map may be gone by now, or another photo may have been asked for.
      if (!came || current?.id !== scene.id) return;
      awaited = null;
      for (const id of recent.slice(1)) setVisible(id, false);
      for (const id of recent.splice(KEEP)) {
        map.removeLayer(id);
        map.removeSource(id);
      }
    },
    hide() {
      current = null;
      awaited = null;
      grayGround(map, null);
      for (const id of recent) setVisible(id, false);
    },
    /** Whether one of these layers is switched on. Undefined for a layer that is not one of them. */
    wants: (id) => (recent.includes(id) ? on.has(id) : undefined),
  };
  return layers;
}
