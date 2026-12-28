/**
 * National Weather Service warnings, turned into shapes for the map.
 *
 * Storm warnings are drawn exactly as the forecaster drew them. Alerts issued
 * for whole counties have no drawn shape, so the county is outlined with
 * dashes instead, which keeps the two from looking equally precise.
 */

import { CONFIG } from '../core/config.js';
import { FetchError, fetchWithMeta } from '../core/net.js';
import { isReal, isWithdrawn, NWS_PAGE, sourceOf } from '../panels/alert-source.js';
import { pointInGeometry } from './geo.js';

/** Warnings that come with a drawn shape and need action within the hour. */
const STORM_EVENTS = [
  'Tornado Warning',
  'Severe Thunderstorm Warning',
  'Flash Flood Warning',
  'Extreme Wind Warning',
  'Snow Squall Warning',
  'Dust Storm Warning',
];
const STATES = 'AR,OK,MO,KS';

export const REGION_WARNINGS_URL = `https://api.weather.gov/alerts/active?area=${STATES}&event=${STORM_EVENTS.map(encodeURIComponent).join(',')}`;

/** Colour never stands alone: each shape also carries its name and end time. */
const KINDS = [
  { kind: 'tornado', test: /tornado|extreme wind/i, color: '#ff3b5c', order: 0 },
  { kind: 'storm', test: /thunderstorm/i, color: '#ffc53d', order: 1 },
  { kind: 'flood', test: /flood/i, color: '#3ddc84', order: 2 },
  { kind: 'other', test: /./, color: '#7cc4ff', order: 3 },
];

export function kindOf(event) {
  return KINDS.find(({ test }) => test.test(event)) ?? KINDS.at(-1);
}

export function endOf(properties) {
  const time = Date.parse(properties?.ends ?? properties?.expires ?? '');
  return Number.isFinite(time) ? time : null;
}

/** A real alert that has not been cancelled or replaced: the same rule as the alert list. */
const stands = (feature) => isReal(feature) && !isWithdrawn(feature);

/**
 * Shapes for the storm warnings in force.
 *
 * @param {(event: string, end: number | null) => string} labelFor
 */
export function warningShapes(features, labelFor, now = Date.now()) {
  return (features ?? [])
    .filter((feature) => {
      const end = endOf(feature.properties);
      return feature.geometry && stands(feature) && (end === null || end > now);
    })
    .map(({ id, geometry, properties: p }) => {
      const { kind, color, order } = kindOf(p.event);
      return {
        type: 'Feature',
        properties: {
          id: p.id ?? id,
          event: p.event,
          area: p.areaDesc ?? '',
          end: endOf(p),
          // Which office issued it, when, and where its full text is.
          ...sourceOf(p, NWS_PAGE),
          exact: true,
          label: labelFor(p.event, endOf(p)),
          kind,
          color,
          order,
        },
        geometry,
      };
    })
    .sort((a, b) => b.properties.order - a.properties.order);
}

/**
 * Dashed county outlines for alerts without a drawn shape, one per county.
 * Where a county has several, the most serious one wins. Only the first county
 * of each alert is marked "named", so its name is not repeated across the map.
 *
 * @param {{ id: string, event: string, rank: number, codes: string[], end: number | null, shape: object | null }[]} alerts
 */
export function countyShapes(alerts, counties, labelFor, now = Date.now()) {
  const wide = alerts
    .filter((alert) => !alert.shape && (alert.end === null || alert.end > now))
    .sort((a, b) => a.rank - b.rank);
  const named = new Set();
  return counties.features.flatMap(({ geometry, properties: { code, zone } }) => {
    const alert = wide.find(({ codes }) => codes.includes(code) || codes.includes(zone));
    if (!alert) return [];
    const { kind, color, order } = kindOf(alert.event);
    const isFirst = !named.has(alert.id);
    named.add(alert.id);
    return [
      {
        type: 'Feature',
        properties: {
          id: alert.id,
          event: alert.event,
          area: alert.area ?? '',
          end: alert.end,
          office: alert.office ?? null,
          sent: alert.sent ?? null,
          link: alert.link ?? null,
          exact: false,
          named: isFirst,
          label: labelFor(alert.event, alert.end),
          kind,
          color,
          order: order + 10, // Drawn warnings come first when names or clicks compete.
        },
        geometry,
      },
    ];
  });
}

/**
 * Reads the weather service's own storm position and motion, for example
 * "2026-12-23T05:16:00-00:00...storm...223DEG...44KT...36.32,-94.05".
 * The degrees say where the storm is coming from.
 */
export function parseMotion(text) {
  const match = /^(\S+?)\.\.\.\w+\.\.\.(\d{1,3})DEG\.\.\.(\d{1,3})KT\.\.\.(.+)$/.exec(text ?? '');
  if (!match) return null;
  const time = Date.parse(match[1]);
  const points = [...match[4].matchAll(/(-?\d+\.\d+),(-?\d+\.\d+)/g)].map(([, lat, lon]) => [
    Number(lon),
    Number(lat),
  ]);
  if (!Number.isFinite(time) || !points.length) return null;
  return {
    time,
    heading: (Number(match[2]) + 180) % 360,
    mph: Number(match[3]) * 1.15078,
    points,
  };
}

/** Where a point ends up after moving some miles in a straight line. */
export function travel([lon, lat], heading, miles) {
  const angle = (heading * Math.PI) / 180;
  const north = (miles * Math.cos(angle)) / 69.055;
  const east = (miles * Math.sin(angle)) / (69.172 * Math.cos((lat * Math.PI) / 180));
  return [lon + east, lat + north];
}

/**
 * A dotted line per storm, from where the weather service last placed it to
 * where the same speed and direction would take it in 15 and 30 minutes.
 * Storms can turn, so this is a guide to direction and not a forecast.
 */
export function motionShapes(features, labelFor, now = Date.now()) {
  return (features ?? []).flatMap((feature) => {
    // The storm of a drill is on no radar, and a warning that was cancelled has
    // no storm left to follow. Neither gets a line.
    if (!stands(feature)) return [];
    const p = feature.properties;
    const motion = parseMotion(p?.parameters?.eventMotionDescription?.[0]);
    const end = endOf(p);
    if (!motion || motion.mph < 5 || (end !== null && end <= now)) return [];
    const { kind } = kindOf(p.event);
    if (kind !== 'tornado' && kind !== 'storm') return [];
    // A long line of storms lists many points. The first and last are enough.
    const starts =
      motion.points.length > 2 ? [motion.points[0], motion.points.at(-1)] : motion.points;
    return starts.flatMap((start, i) => {
      const stops = [0, 15, 30].map((minutes) =>
        travel(start, motion.heading, (motion.mph * minutes) / 60),
      );
      return [
        {
          type: 'Feature',
          properties: { step: -1 },
          geometry: { type: 'LineString', coordinates: stops },
        },
        ...stops.map((coordinates, step) => ({
          type: 'Feature',
          properties: { step, ...(step === 2 && i === 0 ? { label: labelFor(motion) } : {}) },
          geometry: { type: 'Point', coordinates },
        })),
      ];
    });
  });
}

/**
 * How many storm warnings of each kind there are, and which drawn areas hold a
 * place. A flood advisory near us has a drawn area too. It matters to that place,
 * but it must not be counted as a flash flood warning.
 */
export function summarize(shapes, city) {
  const counts = { tornado: 0, storm: 0, flood: 0, other: 0 };
  const storms = shapes.filter(({ properties }) => STORM_EVENTS.includes(properties.event));
  for (const { properties } of storms) counts[properties.kind] += 1;
  return {
    counts,
    total: storms.length,
    here: shapes.filter(({ geometry }) => pointInGeometry(city.lon, city.lat, geometry)),
  };
}

export async function loadRegionWarnings(signal) {
  const { data, savedAt } = await fetchWithMeta(REGION_WARNINGS_URL, {
    signal,
    timeout: CONFIG.ALERT_TIMEOUT_MS,
  });
  if (savedAt) throw new FetchError('Only an old copy of the warnings is available');
  // An answer without a list must never be read as "no warnings".
  if (!Array.isArray(data?.features)) throw new FetchError('The warning list was missing');
  return data.features;
}
