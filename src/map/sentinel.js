/**
 * Sentinel-2: a fresh 10-metre picture of the region every few days.
 *
 * The scenes are published free on the AWS Open Data programme. One satellite
 * pass over Northwest Arkansas arrives as up to four square scenes (sometimes
 * cut in two), so scenes are grouped back into passes before anything is shown.
 */

import { timeLimit } from '../core/net.js';

const SEARCH = 'https://earth-search.aws.element84.com/v1/search';

/** Benton and Washington counties. */
export const HOME_BOUNDS = [-94.62, 35.7, -93.55, 36.52];
const SQUARES = ['15SUA', '15SVA', '15SUV', '15SVV'];

export const SENTINEL_MIN_ZOOM = 8;
export const SENTINEL_MAX_ZOOM = 14;

export function buildSearch({ from, to, limit = 100 }) {
  return {
    collections: ['sentinel-2-l2a'],
    bbox: HOME_BOUNDS,
    datetime: `${from.toISOString().slice(0, 19)}Z/${to.toISOString().slice(0, 19)}Z`,
    limit,
  };
}

/**
 * Groups scenes into passes, newest first. A pass is one satellite crossing:
 * the same spacecraft within the same half hour.
 */
export function groupPasses(features) {
  const passes = new Map();
  for (const feature of features ?? []) {
    const { properties: p, assets, id } = feature;
    const square = SQUARES.find((name) => id?.includes(name));
    const url = assets?.visual?.href;
    if (!square || !url?.startsWith('https://') || !p?.datetime) continue;
    const time = new Date(p.datetime);
    const key = `${p.platform}-${p.datetime.slice(0, 10)}`;
    const pass = passes.get(key) ?? { id: key, takenAt: time, scenes: [] };
    pass.scenes.push({ url, square, cloud: p['eo:cloud_cover'] ?? 100, time });
    if (time < pass.takenAt) pass.takenAt = time;
    passes.set(key, pass);
  }
  return [...passes.values()]
    .map((pass) => ({
      ...pass,
      squares: new Set(pass.scenes.map((scene) => scene.square)).size,
      cloud: pass.scenes.reduce((sum, scene) => sum + scene.cloud, 0) / pass.scenes.length,
    }))
    .sort((a, b) => b.takenAt - a.takenAt);
}

/** The newest complete pass that is mostly clear, or else the clearest one there is. */
export function bestPass(passes, maxCloud = 15) {
  const complete = passes.filter((pass) => pass.squares === SQUARES.length);
  const pool = complete.length ? complete : passes;
  return (
    pool.find((pass) => pass.cloud <= maxCloud) ??
    [...pool].sort((a, b) => a.cloud - b.cloud)[0] ??
    null
  );
}

async function search(range, signal) {
  const response = await fetch(SEARCH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildSearch(range)),
    credentials: 'omit',
    signal: timeLimit(15_000, signal),
  });
  if (!response.ok) throw new Error(`Satellite search returned HTTP ${response.status}`);
  return groupPasses((await response.json()).features);
}

/** Passes from the last few weeks, newest first. */
export function recentPasses(signal, now = new Date()) {
  return search({ from: new Date(now - 45 * 86_400_000), to: now }, signal);
}

/** The pass on one particular day, for the saved before-and-after views. */
export async function passOn(day, signal) {
  const passes = await search(
    { from: new Date(`${day}T00:00:00Z`), to: new Date(`${day}T23:59:59Z`), limit: 20 },
    signal,
  );
  if (!passes.length) throw new Error(`No satellite picture found for ${day}`);
  return passes[0];
}

/** What the tile worker needs to draw this pass. Clearest scenes are laid down first. */
export function passSources(pass) {
  return [...pass.scenes]
    .sort((a, b) => a.cloud - b.cloud)
    .map(({ url }) => ({ url, nodata: true }));
}
