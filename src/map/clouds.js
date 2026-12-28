/**
 * Live clouds from the GOES weather satellites, as one picture of the region
 * per frame: true colour by day; cloud tops and city lights by night.
 *
 * NOAA's own server is used first because it is the freshest. NASA carries the
 * same product as a backup, but lists its newest frames before they are filled
 * in, so an all-black frame is treated as missing rather than drawn.
 */

import { timeLimit } from '../core/net.js';

const NOAA =
  'https://satellitemaps.nesdis.noaa.gov/arcgis/rest/services/MERGEDGC_Last_24hr/ImageServer';
const NASA = 'https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi';

/** The area the live view covers: storms usually cross it on the way to Arkansas. */
export const REGION = [-101, 31, -87.5, 41];
const WIDTH = 1200;
const STEP = 600_000;

const EARTH = 20037508.342789244;
const toMetres = (lon, lat) => [
  (lon / 180) * EARTH,
  (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / Math.PI) * EARTH,
];

const [x0, y0] = toMetres(REGION[0], REGION[1]);
const [x1, y1] = toMetres(REGION[2], REGION[3]);
const HEIGHT = Math.round((WIDTH * (y1 - y0)) / (x1 - x0));
const BBOX = [x0, y0, x1, y1].map((v) => v.toFixed(1)).join(',');

/** The region in the 0-to-1 square the map's drawing code works in: west, north, east, south. */
export const REGION_UNIT = [
  (x0 + EARTH) / (2 * EARTH),
  (EARTH - y1) / (2 * EARTH),
  (x1 + EARTH) / (2 * EARTH),
  (EARTH - y0) / (2 * EARTH),
];

export function noaaFrameUrl(time) {
  return `${NOAA}/exportImage?bbox=${BBOX}&bboxSR=3857&imageSR=3857&size=${WIDTH},${HEIGHT}&format=jpg&compressionQuality=80&time=${time}&f=image`;
}

export function nasaFrameUrl(time) {
  const iso = `${new Date(time).toISOString().slice(0, 19)}Z`;
  return `${NASA}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=GOES-East_ABI_GeoColor&STYLES=&FORMAT=image/jpeg&CRS=EPSG:3857&BBOX=${BBOX}&WIDTH=${WIDTH}&HEIGHT=${HEIGHT}&TIME=${iso}`;
}

/** Start times of the frames NOAA holds, oldest first. */
export function parseNoaaTimes(payload) {
  const times = (payload?.features ?? [])
    .map((feature) => feature.attributes?.start_time)
    .filter(Number.isFinite);
  return [...new Set(times)].sort((a, b) => a - b);
}

/** NASA publishes on the ten-minute marks and usually runs over half an hour behind. */
export function guessNasaTimes(now, count) {
  const newest = Math.floor((now - 30 * 60_000) / STEP) * STEP;
  return Array.from({ length: count }, (_, i) => newest - (count - 1 - i) * STEP);
}

/** Lists the newest frames, oldest first, and says where they come from. */
export async function listCloudFrames({ count = 13, signal, now = Date.now() } = {}) {
  try {
    const query = `${NOAA}/query?where=1%3D1&outFields=start_time&returnGeometry=false&orderByFields=start_time%20DESC&resultRecordCount=${count}&f=json`;
    const response = await fetch(query, {
      credentials: 'omit',
      signal: timeLimit(8000, signal),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const times = parseNoaaTimes(await response.json());
    if (!times.length) throw new Error('No frames listed');
    return times.map((time) => ({ time, url: noaaFrameUrl(time) }));
  } catch (error) {
    if (signal?.aborted) throw error;
    // Ask for a few extra, since the newest ones may turn out to be blank.
    return guessNasaTimes(now, count + 4).map((time) => ({ time, url: nasaFrameUrl(time) }));
  }
}

/** True when a picture has no light in it anywhere: a frame that was never filled in. */
export function isBlank(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) return false;
  }
  return true;
}

/** @returns {Promise<ImageBitmap | null>} null for a blank frame */
export async function loadCloudFrame(url, signal) {
  const response = await fetch(url, {
    credentials: 'omit',
    signal: timeLimit(20_000, signal),
  });
  const type = response.headers.get('content-type') ?? '';
  // Both servers can answer 200 with an error message in place of a picture.
  if (!response.ok || !type.startsWith('image/')) {
    throw new Error(`Cloud picture unavailable (HTTP ${response.status})`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  const probe = new OffscreenCanvas(24, 24).getContext('2d', { willReadFrequently: true });
  probe.drawImage(bitmap, 0, 0, 24, 24);
  if (isBlank(probe.getImageData(0, 0, 24, 24).data)) {
    bitmap.close();
    return null;
  }
  return bitmap;
}

/**
 * How dark it is over the region: 0 in daylight, 1 at night, in between at dusk.
 * Low-precision sun position, good to well under a degree.
 */
export function nightAmount(time, lon = -94.2, lat = 36.2) {
  const rad = Math.PI / 180;
  const days = time / 86_400_000 - 10957.5;
  const mean = (357.528 + 0.9856003 * days) * rad;
  const ecliptic =
    (280.46 + 0.9856474 * days + 1.915 * Math.sin(mean) + 0.02 * Math.sin(2 * mean)) * rad;
  const tilt = 23.439 * rad;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(ecliptic));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic));
  const sidereal = (280.46062 + 360.98564737 * days + lon) * rad;
  const altitude = Math.asin(
    Math.sin(lat * rad) * Math.sin(declination) +
      Math.cos(lat * rad) * Math.cos(declination) * Math.cos(sidereal - ascension),
  );
  return Math.min(1, Math.max(0, (4 - altitude / rad) / 10));
}
