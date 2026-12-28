/**
 * USDA aerial photos (NAIP): sharp, public-domain, and dated to the day.
 *
 * Each photo covers a quarter of a 7.5-minute map sheet and its file name says
 * which one, so everything about coverage is worked out from the names listed
 * in data/aerial-index.json. No lookup service is needed while the map runs.
 *
 * Tiles come from a public tile service because that takes about 20 KB each.
 * If the service fails, the same tile is cut from the original photo instead,
 * which is heavier but depends on nothing except the file being there.
 */

import { timeLimit } from '../core/net.js';
import { lonLatToTile } from './geo.js';

const TILE_SERVICE =
  'https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad';
const SHEET = 0.125;
const HALF = SHEET / 2;

/** Zoom at which a tile first needs no more than four photos. */
export const AERIAL_MIN_ZOOM = 13;

/** The deepest tile zoom worth asking for at a given photo sharpness. */
export function aerialMaxZoom(metres) {
  if (metres <= 0.3) return 19;
  return metres <= 0.6 ? 18 : 17;
}

/** Bounds [west, south, east, north] of a quarter sheet such as "3609455se". */
export function quarterBounds(code) {
  const south = Number(code.slice(0, 2));
  const west = -(Number(code.slice(2, 5)) + 1);
  const number = Number(code.slice(5, 7)) - 1;
  const top = south + 1 - Math.floor(number / 8) * SHEET;
  const left = west + (number % 8) * SHEET;
  const north = code[7] === 'n' ? top : top - HALF;
  const edge = code[8] === 'w' ? left : left + HALF;
  return [edge, north - HALF, edge + HALF, north];
}

/** The quarter sheet that contains a point. */
export function quarterAt(lon, lat) {
  const south = Math.floor(lat);
  const westDegree = Math.floor(lon);
  const row = Math.min(7, Math.floor((south + 1 - lat) / SHEET));
  const col = Math.min(7, Math.floor((lon - westDegree) / SHEET));
  const top = south + 1 - row * SHEET;
  const left = westDegree + col * SHEET;
  const number = String(row * 8 + col + 1).padStart(2, '0');
  const degree = `${south}${String(-westDegree - 1).padStart(3, '0')}`;
  return `${degree}${number}${lat >= top - HALF ? 'n' : 's'}${lon < left + HALF ? 'w' : 'e'}`;
}

function parseDate(digits) {
  return new Date(Date.UTC(+digits.slice(0, 4), +digits.slice(4, 6) - 1, +digits.slice(6, 8), 18));
}

/** Turns the compact JSON index into fast lookups by year and quarter sheet. */
export function readAerialIndex(raw) {
  const years = new Map();
  for (const [year, { folder, res, gsd, shortNames, files }] of Object.entries(raw.years)) {
    const photos = new Map();
    for (const [dates, codes] of Object.entries(files)) {
      // The first date is the flight. A second one is when the file was made.
      const [flight] = dates.split('_');
      for (const code of codes.split(' ')) {
        const sheet = code.slice(0, 7);
        const name = `m_${sheet}_${code.slice(7)}_15_${res}_`;
        photos.set(code, {
          // The tile service goes by both dates, but some years' files are named by the first alone.
          id: `ar_${name}${dates}`,
          url: `${raw.base}${year}/${folder}/${sheet.slice(0, 5)}/${name}${shortNames ? flight : dates}.tif`,
          takenAt: parseDate(flight),
        });
      }
    }
    years.set(Number(year), { year: Number(year), metres: gsd, photos });
  }
  return years;
}

/** The photo under a point in a given year, or null outside the covered area. */
export function photoAt(years, year, lon, lat) {
  return years.get(year)?.photos.get(quarterAt(lon, lat)) ?? null;
}

/** Every photo a tile needs, each with the rectangle of the tile it fills. */
export function photosForTile(years, year, { z, x, y, size }) {
  const photos = years.get(year)?.photos;
  if (!photos) return [];
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
  const north = lat(y);
  const south = lat(y + 1);

  const found = [];
  for (let gy = Math.floor(south / HALF); gy * HALF < north; gy += 1) {
    for (let gx = Math.floor(west / HALF); gx * HALF < east; gx += 1) {
      const code = quarterAt((gx + 0.5) * HALF, (gy + 0.5) * HALF);
      const photo = photos.get(code);
      if (!photo) continue;
      const [w, s, e, t] = quarterBounds(code);
      const nw = lonLatToTile(w, t, z);
      const se = lonLatToTile(e, s, z);
      // Both neighbours round the shared edge the same way, so no gap or overlap appears.
      const edge = (value, origin) =>
        Math.min(size, Math.max(0, Math.round((value - origin) * size)));
      const clip = [edge(nw.x, x), edge(nw.y, y), edge(se.x, x), edge(se.y, y)];
      if (clip[0] < clip[2] && clip[1] < clip[3]) found.push({ ...photo, clip });
    }
  }
  return found;
}

export function serviceTileUrl(photo, { z, x, y, size }) {
  const query = `collection=naip&item=${photo.id}&assets=image&asset_bidx=image%7C1%2C2%2C3`;
  return `${TILE_SERVICE}/${z}/${x}/${y}@${size / 256}x.jpg?${query}`;
}

async function fromService(photo, tile, signal) {
  const response = await fetch(serviceTileUrl(photo, tile), {
    credentials: 'omit',
    signal: timeLimit(12_000, signal),
  });
  if (!response.ok) throw new Error(`Aerial tile returned HTTP ${response.status}`);
  return createImageBitmap(await response.blob());
}

/**
 * Builds one aerial tile.
 *
 * @param {(tile: object, sources: object[], signal: AbortSignal) => Promise<ImageBitmap>} fromFiles
 *   the slower route that reads the photo files themselves
 * @returns {Promise<ImageBitmap | null>} null where no photo was taken that year
 */
export async function aerialTile(years, year, tile, signal, fromFiles) {
  const photos = photosForTile(years, year, tile);
  if (!photos.length) return null;
  const asked = photos.map((photo) => fromService(photo, tile, signal));
  try {
    const images = await Promise.all(asked);
    if (images.length === 1 && photos[0].clip.join() === `0,0,${tile.size},${tile.size}`) {
      return images[0];
    }
    const canvas = new OffscreenCanvas(tile.size, tile.size);
    const context = canvas.getContext('2d');
    images.forEach((image, i) => {
      const [x0, y0, x1, y1] = photos[i].clip;
      context.drawImage(image, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      image.close();
    });
    return canvas.transferToImageBitmap();
  } catch (error) {
    // One photo that fails leaves the others without a use, also those that
    // are still on their way. A picture holds its memory until it is closed,
    // and nothing else would close these.
    for (const one of asked) one.then((image) => image.close()).catch(() => {});
    if (signal.aborted) throw error;
    return fromFiles(
      tile,
      photos.map(({ url, clip }) => ({ url, clip })),
      signal,
    );
  }
}
