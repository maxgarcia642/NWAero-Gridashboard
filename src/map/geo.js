/**
 * Map geometry. Pure functions, no DOM and no network.
 *
 * Three coordinate systems meet here: longitude/latitude (what people and the
 * weather service use), Web Mercator tiles (what the map draws) and UTM zone
 * 15 north in metres (how the aerial photos and Sentinel-2 scenes are stored).
 */

const RAD = Math.PI / 180;

/** Fractional tile position of a point at zoom z. */
export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const sin = Math.sin(lat * RAD);
  return {
    x: ((lon + 180) / 360) * n,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n,
  };
}

/** Longitude and latitude of a fractional tile position at zoom z. */
export function tileToLonLat(x, y, z) {
  const n = 2 ** z;
  return {
    lon: (x / n) * 360 - 180,
    lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD,
  };
}

/** Bounds of a whole tile as [west, south, east, north]. */
export function tileBounds(z, x, y) {
  const nw = tileToLonLat(x, y, z);
  const se = tileToLonLat(x + 1, y + 1, z);
  return [nw.lon, se.lat, se.lon, nw.lat];
}

/** Ground size in metres of one pixel of a 256-pixel tile. */
export function metresPerPixel(z, lat) {
  return (156543.03392804097 * Math.cos(lat * RAD)) / 2 ** z;
}

/*
 * Transverse Mercator, Krüger series to the third order. That is accurate to
 * well under a millimetre inside a UTM zone, against pixels of 30 cm or more.
 */
const F = 1 / 298.257223563;
const N1 = F / (2 - F);
const N2 = N1 * N1;
const N3 = N2 * N1;
const RECTIFYING_RADIUS = (6378137 / (1 + N1)) * (1 + N2 / 4 + (N2 * N2) / 64);
const ALPHA = [
  N1 / 2 - (2 * N2) / 3 + (5 * N3) / 16,
  (13 * N2) / 48 - (3 * N3) / 5,
  (61 * N3) / 240,
];
const E = (2 * Math.sqrt(N1)) / (1 + N1);
const K0 = 0.9996;
const CENTRAL_MERIDIAN = -93;

/** Easting and northing in UTM zone 15 north, the zone that holds all of Arkansas. */
export function toUtm15(lon, lat) {
  const phi = lat * RAD;
  const lambda = (lon - CENTRAL_MERIDIAN) * RAD;
  const sin = Math.sin(phi);
  const t = Math.sinh(Math.atanh(sin) - E * Math.atanh(E * sin));
  const xi = Math.atan2(t, Math.cos(lambda));
  const eta = Math.atanh(Math.sin(lambda) / Math.hypot(1, t));
  let e = eta;
  let n = xi;
  for (let j = 0; j < 3; j += 1) {
    const k = 2 * (j + 1);
    e += ALPHA[j] * Math.cos(k * xi) * Math.sinh(k * eta);
    n += ALPHA[j] * Math.sin(k * xi) * Math.cosh(k * eta);
  }
  return {
    e: 500000 + K0 * RECTIFYING_RADIUS * e,
    n: K0 * RECTIFYING_RADIUS * n,
  };
}

/** Smallest [west, south, east, north] box around any GeoJSON geometry. */
export function boundsOf(geometry) {
  const box = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  const visit = (part) => {
    if (typeof part[0] !== 'number') {
      part.forEach(visit);
      return;
    }
    box[0] = Math.min(box[0], part[0]);
    box[1] = Math.min(box[1], part[1]);
    box[2] = Math.max(box[2], part[0]);
    box[3] = Math.max(box[3], part[1]);
  };
  visit(geometry.coordinates);
  return box;
}

/** Even-odd rule over one ring of [lon, lat] pairs. */
function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Is a point inside a GeoJSON Polygon or MultiPolygon? Holes are respected. */
export function pointInGeometry(lon, lat, geometry) {
  if (!geometry) return false;
  const polygons =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];
  return polygons.some(
    ([outer, ...holes]) =>
      outer && inRing(lon, lat, outer) && !holes.some((hole) => inRing(lon, lat, hole)),
  );
}

/** Miles from a point to the nearest edge of a geometry; 0 when inside it. */
export function milesToGeometry(lon, lat, geometry) {
  if (!geometry) return null;
  if (pointInGeometry(lon, lat, geometry)) return 0;
  const polygons =
    geometry.type === 'Polygon' ? [geometry.coordinates] : (geometry.coordinates ?? []);
  // Flat-earth miles around the point: fine at the tens of miles this is used for.
  const kx = 69.172 * Math.cos(lat * RAD);
  const ky = 69.055;
  let best = Number.POSITIVE_INFINITY;
  for (const ring of polygons.flat()) {
    for (let i = 1; i < ring.length; i += 1) {
      const ax = (ring[i - 1][0] - lon) * kx;
      const ay = (ring[i - 1][1] - lat) * ky;
      const bx = (ring[i][0] - lon) * kx;
      const by = (ring[i][1] - lat) * ky;
      const dx = bx - ax;
      const dy = by - ay;
      const length = dx * dx + dy * dy;
      const along = length ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length)) : 0;
      best = Math.min(best, Math.hypot(ax + along * dx, ay + along * dy));
    }
  }
  return Number.isFinite(best) ? best : null;
}
