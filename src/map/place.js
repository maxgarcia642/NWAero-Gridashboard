/**
 * The reader's own position, which the map asks the browser for only when they
 * press its location button.
 *
 * The position stays in this page's memory. It is compared with the warnings
 * here, on the device. It is never sent anywhere and never saved.
 */

import { t } from '../i18n/index.js';
import { pointInGeometry } from './geo.js';

/** A position older than this says nothing about someone on the move. */
export const PLACE_LASTS = 10 * 60_000;

const METRES_PER_MILE = 1609.344;
/** A phone knows its place to a few yards. A computer without GPS can be miles off. */
const ROUGH_FROM_MILES = 0.5;

/** What the browser's answer is worth to us: where, how sure, and when. */
export function readPosition({ coords }, now = Date.now()) {
  return {
    lon: coords.longitude,
    lat: coords.latitude,
    miles: (coords.accuracy ?? 0) / METRES_PER_MILE,
    at: now,
  };
}

/**
 * What the drawn warnings mean for that position, in a sentence or two. Empty
 * when the position is unknown or old, or when there is no warning to compare.
 *
 * @param {{ lon?: number, lat?: number, miles?: number, at: number, beyond?: boolean } | null} place
 * @param {object[]} shapes the drawn warnings, each with its label
 * @param {number} total how many storm warnings the map shows in all
 */
export function describePlace(place, shapes, total, now = Date.now()) {
  if (!place || now - place.at > PLACE_LASTS) return '';
  if (place.beyond) return t('map.youBeyond');
  const inside = shapes.filter(({ geometry }) => pointInGeometry(place.lon, place.lat, geometry));
  if (!inside.length && !total) return '';
  const { miles } = place;
  return [
    inside.length
      ? t('map.youInside', { list: inside.map(({ properties }) => properties.label).join('; ') })
      : t('map.youOutside'),
    // Near the edge of a warning, a rough position can land on the wrong side of it.
    miles >= ROUGH_FROM_MILES &&
      t('map.youRough', { miles: miles < 10 ? miles.toFixed(1) : Math.round(miles) }),
  ]
    .filter(Boolean)
    .join(' ');
}
