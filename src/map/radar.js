/**
 * Radar frames from the Iowa Environmental Mesonet's national NEXRAD mosaic,
 * which is updated every five minutes and kept for years.
 */

import { timeLimit } from '../core/net.js';

const LATEST = 'https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json';
const TILES = 'https://mesonet.agron.iastate.edu/c/tile.py/1.0.0';

/** The mosaic's own detail runs out here; asking for more would only repeat pixels. */
export const RADAR_MAX_ZOOM = 8;

const pad = (n) => String(n).padStart(2, '0');

/** "202612230545", the way the mosaic names its frames. Always UTC. */
export function radarStamp(time) {
  const d = new Date(time);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

export function radarTileUrl(time) {
  return `${TILES}/ridge::USCOMP-N0Q-${radarStamp(time)}/{z}/{x}/{y}.png`;
}

/** Radar squares go through radarTile() below when their address starts with this. */
export const RADAR_PROTOCOL = 'radar';

const SECOND_TRY = 3000;

/** Squares that were asked for and have not arrived yet. */
const missing = new Set();

/**
 * The server tells browsers to keep its answers for two weeks, even "I do not have
 * that yet". So after a failure the next try goes past the browser's own copy.
 */
async function askForSquare(address, signal) {
  const cache = missing.has(address) ? 'reload' : 'default';
  missing.add(address);
  const response = await fetch(address, {
    credentials: 'omit',
    cache,
    signal: timeLimit(20_000, signal),
  });
  if (!response.ok) throw new Error(`Radar returned HTTP ${response.status}`);
  const data = await response.arrayBuffer();
  missing.delete(address);
  return { data };
}

/** Loads one square of radar for the map. */
export async function radarTile({ url }, { signal }) {
  const address = url.replace(`${RADAR_PROTOCOL}:`, 'https:');
  try {
    return await askForSquare(address, signal);
  } catch {
    signal.throwIfAborted();
    // A new frame is announced a few seconds before the server has all of its squares.
    await new Promise((resolve) => setTimeout(resolve, SECOND_TRY));
    signal.throwIfAborted();
    return askForSquare(address, signal);
  }
}

/** The newest frame plus one every ten minutes before it, oldest first. */
export function radarTimes(newest, { minutes = 120, step = 10 } = {}) {
  const times = [];
  for (let back = minutes; back >= 0; back -= step) times.push(newest - back * 60_000);
  return times;
}

/** With a smaller share of the country's radars than this, the picture has holes in it. */
const FULL_ENOUGH = 0.9;

/** "144/147" says that 144 of 147 radars are in the picture. Null when it says nothing. */
function shareOfRadars(quorum) {
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(quorum ?? '');
  return match && Number(match[2]) > 0 ? Number(match[1]) / Number(match[2]) : null;
}

/**
 * When the newest picture was taken, and whether radars are missing from it.
 * @returns {Promise<{ time: number, incomplete: boolean }>}
 */
export async function newestRadar(signal) {
  const response = await fetch(LATEST, {
    credentials: 'omit',
    cache: 'no-cache',
    signal: timeLimit(10_000, signal),
  });
  if (!response.ok) throw new Error(`Radar returned HTTP ${response.status}`);
  const meta = (await response.json())?.meta;
  const time = Date.parse(meta?.valid);
  if (!Number.isFinite(time)) throw new Error('Radar did not say when it was taken');
  const share = shareOfRadars(meta.radar_quorum);
  return { time, incomplete: share !== null && share < FULL_ENOUGH };
}

/**
 * The mosaic's colours by reflectivity, for the legend. Values are dBZ.
 * "word" is the plain-language band an ordinary reader needs. Moderate rain has
 * none: there is no room, and it is clear from its neighbours.
 */
export const RADAR_SCALE = [
  { dbz: 15, color: '#60b4d4', word: 'light' },
  { dbz: 20, color: '#43d67e' },
  { dbz: 25, color: '#0eb314' },
  { dbz: 30, color: '#0b840e' },
  { dbz: 35, color: '#327308' },
  { dbz: 40, color: '#ffe200', word: 'heavy' },
  { dbz: 45, color: '#ffac00' },
  { dbz: 50, color: '#f80000', word: 'intense' },
  { dbz: 55, color: '#aa0000' },
  { dbz: 60, color: '#ffeaff' },
  { dbz: 65, color: '#f960fa', word: 'hail' },
];
