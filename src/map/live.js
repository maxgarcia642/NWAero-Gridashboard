/**
 * The live view: satellite clouds and radar on one timeline.
 *
 * The newest frame of each is loaded first so something useful is on screen
 * quickly. The rest of the two-hour loop follows only when it is wanted.
 */

import { createCloudLayer } from './cloud-layer.js';
import { listCloudFrames, loadCloudFrame, nightAmount } from './clouds.js';
import {
  newestRadar,
  RADAR_MAX_ZOOM,
  RADAR_PROTOCOL,
  radarStamp,
  radarTileUrl,
  radarTimes,
} from './radar.js';
import { whenLoaded } from './scenes.js';
import { buildTimeline, createPlayer } from './timeline.js';

const RADAR_OPACITY = 0.72;
const STEP_TIME = 420;
/** Radar this old means the feed has stalled, not that it is merely behind. */
export const LATE_RADAR = 15 * 60_000;

/** The map layer, and its source, that hold the radar of one moment. */
export const radarLayer = (time) => `radar-${radarStamp(time)}`;

/** Runs jobs a few at a time so the loop does not crowd out everything else. */
export async function inBatches(items, size, job) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await job(queue.shift());
    }),
  );
}

/**
 * @param {object} map
 * @param {string} before the layer that live pictures stay underneath
 * @param {{ onStep: Function, onPlaying: Function, onProgress: Function, shown?: object }} events
 *   shown: which of radar and clouds the reader has switched on. Both, if it is left out.
 */
export function createLive(map, before, { onStep, onPlaying, onProgress, shown = {} }) {
  const clouds = createCloudLayer();
  map.addLayer(clouds, before);

  // A map that is built again, for a new language, keeps what was switched off.
  const visible = { radar: shown.radar ?? true, clouds: shown.clouds ?? true };
  const radarLayers = new Map();
  const blankFrames = new Set();
  const failedFrames = new Set();
  let radar = [];
  let cloudFrames = [];
  let timeline = [];
  let wantLoop = false;
  let loop = null;
  let active = false;
  let work = new AbortController();

  const player = createPlayer({
    delay: STEP_TIME,
    onShow: show,
    onState: onPlaying,
  });

  function show(index, playing) {
    const step = timeline[index];
    if (!step) return;
    for (const [time, id] of radarLayers) {
      const on = active && visible.radar && time === step.radar;
      map.setPaintProperty(id, 'raster-opacity', on ? RADAR_OPACITY : 0);
    }
    // A step from before the first cloud picture has radar alone. The picture
    // of a later hour must not stay up over it.
    if (step.cloud === null) clouds.show(null);
    else if (clouds.has(step.cloud)) clouds.show(step.cloud, playing ? STEP_TIME * 0.8 : 0);
    // Only ever report what is really on screen, not what the step asked for.
    onStep({
      index,
      count: timeline.length,
      radar: visible.radar && radarLayers.has(step.radar) ? step.radar : null,
      clouds: visible.clouds ? clouds.shown : null,
      isNewest: index === timeline.length - 1,
    });
    // A picture can still arrive after a switch to the photos, which set the ground themselves.
    if (!active) return;
    map.setPaintProperty('base', 'raster-brightness-max', 0.85 - 0.35 * nightAmount(step.time));
  }

  function addRadar(time) {
    if (radarLayers.has(time)) return radarLayers.get(time);
    const id = radarLayer(time);
    map.addSource(id, {
      type: 'raster',
      tiles: [radarTileUrl(time).replace('https:', `${RADAR_PROTOCOL}:`)],
      tileSize: 256,
      maxzoom: RADAR_MAX_ZOOM,
    });
    map.addLayer(
      {
        id,
        type: 'raster',
        source: id,
        layout: { visibility: active && visible.radar ? 'visible' : 'none' },
        paint: {
          'raster-opacity': 0,
          // Without this each frame fades in, and on a slow phone it never gets there.
          'raster-opacity-transition': { duration: 0, delay: 0 },
          'raster-resampling': 'nearest',
          'raster-fade-duration': 0,
        },
      },
      before,
    );
    radarLayers.set(time, id);
    return id;
  }

  function dropRadar(keep) {
    for (const [time, id] of radarLayers) {
      if (keep.has(time)) continue;
      map.removeLayer(id);
      map.removeSource(id);
      radarLayers.delete(time);
    }
  }

  /** Whether a picture is ready to show. One that failed is asked for again next time. */
  async function fetchClouds({ time, url }, signal) {
    if (clouds.has(time) || blankFrames.has(time)) return clouds.has(time);
    try {
      const bitmap = await loadCloudFrame(url, signal);
      // Called off while the picture was being read: nobody is left to draw it.
      if (signal.aborted) bitmap?.close();
      signal.throwIfAborted();
      failedFrames.delete(time);
      if (bitmap) clouds.add(time, bitmap);
      else blankFrames.add(time);
      return Boolean(bitmap);
    } catch {
      signal.throwIfAborted();
      failedFrames.add(time);
      return false;
    }
  }

  /** Whether any cloud picture of the current list has arrived. */
  const haveClouds = () => cloudFrames.some(({ time }) => clouds.has(time));

  function rebuild() {
    // A picture that is missing gives way to the one before it, not to an empty sky.
    const good = cloudFrames.filter(
      ({ time }) => !blankFrames.has(time) && !failedFrames.has(time),
    );
    timeline = buildTimeline(
      radar,
      good.map(({ time }) => time),
    );
    clouds.keep(cloudFrames.map(({ time }) => time));
    player.resize(timeline.length);
  }

  async function loadLoop(signal) {
    const total = radar.length + cloudFrames.length;
    let done = 0;
    const tick = () => {
      // Radar that was asked for still arrives after the loop was called off.
      if (signal.aborted) return;
      done += 1;
      onProgress(done, total);
    };
    onProgress(0, total);
    for (const time of radar) addRadar(time);
    await Promise.all([
      inBatches([...cloudFrames].reverse(), 3, async (frame) => {
        await fetchClouds(frame, signal);
        signal.throwIfAborted();
        tick();
      }),
      ...radar.map((time) => whenLoaded(map, radarLayers.get(time)).then(tick)),
    ]);
    signal.throwIfAborted();
    onProgress(total, total);
  }

  const live = {
    player,

    /**
     * Fetches the newest frames. Rejects only if there is nothing at all to show.
     * @returns {Promise<{ radar: boolean, clouds: boolean, incomplete: boolean }>}
     *   what is up to date, and whether radars are missing from the newest picture
     */
    async refresh() {
      work.abort();
      work = new AbortController();
      const { signal } = work;
      const [radarNews, cloudNews] = await Promise.allSettled([
        newestRadar(signal),
        listCloudFrames({ signal }),
      ]);
      signal.throwIfAborted();
      if (radarNews.status === 'fulfilled') radar = radarTimes(radarNews.value.time);
      if (cloudNews.status === 'fulfilled') cloudFrames = cloudNews.value;
      if (!radar.length && !cloudFrames.length) throw radarNews.reason ?? cloudNews.reason;

      if (radar.length) {
        const newest = addRadar(radar.at(-1));
        // Keep the old frame up until its replacement is ready to draw.
        if (timeline.length) await whenLoaded(map, newest);
      }
      signal.throwIfAborted();
      // Every time of the loop moves on with the newest one. A reader who has
      // stopped on an earlier step needs its new radar before the old one goes.
      if (wantLoop) for (const time of radar) addRadar(time);
      rebuild();
      dropRadar(new Set(wantLoop ? radar : radar.slice(-1)));

      // The newest listed picture can be empty, so step back until one is not.
      for (const frame of [...cloudFrames].reverse().slice(0, 6)) {
        const loaded = await fetchClouds(frame, signal);
        signal.throwIfAborted();
        if (loaded) break;
      }
      rebuild();
      // The list of cloud pictures can be a guess, so only a picture that came counts.
      if (!radar.length && !haveClouds()) {
        throw radarNews.reason ?? new Error('No live pictures');
      }
      if (wantLoop) await loadLoop(signal);
      const fresh = radarNews.status === 'fulfilled';
      return {
        radar: fresh,
        clouds: haveClouds(),
        incomplete: fresh && radarNews.value.incomplete,
      };
    },

    /** Loads the whole loop. Calling it again waits for the same load. */
    prepare() {
      wantLoop = true;
      loop ??= loadLoop(work.signal)
        .then(rebuild)
        .catch((error) => {
          loop = null;
          throw error;
        });
      return loop;
    },

    setLayer(name, on) {
      visible[name] = on;
      live.apply();
    },

    apply() {
      const state = (on) => (active && on ? 'visible' : 'none');
      map.setLayoutProperty(clouds.id, 'visibility', state(visible.clouds));
      for (const id of radarLayers.values()) {
        map.setLayoutProperty(id, 'visibility', state(visible.radar));
      }
      show(player.index, false);
      if (!active) map.setPaintProperty('base', 'raster-brightness-max', 1);
    },

    start() {
      active = true;
      live.apply();
    },

    stop() {
      player.pause();
      active = false;
      live.apply();
    },

    /** Calls off whatever is still on its way. The map is about to be removed. */
    end() {
      work.abort();
      player.pause();
    },

    /** Whether a radar layer is switched on. Undefined for a layer that is not one of these. */
    wants(id) {
      for (const layer of radarLayers.values()) if (layer === id) return active && visible.radar;
      return undefined;
    },
  };
  return live;
}
