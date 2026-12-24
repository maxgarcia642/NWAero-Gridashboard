/**
 * Builds the two small shape files the map ships with. Both come straight from
 * National Weather Service servers and are in the public domain.
 *
 *   src/map/data/counties.json        outlines of the four home counties
 *   src/map/data/tornadoes-2024.json  surveyed tracks of the May 26, 2024 tornadoes
 *
 * Neither changes from day to day, so run this only when one of them should:
 *   node scripts/build-map-shapes.mjs
 */

import { writeFile } from 'node:fs/promises';

const OUT = new URL('../src/map/data/', import.meta.url);
const COUNTIES = { ARC007: 'ARZ001', ARC015: 'ARZ002', ARC143: 'ARZ010', ARC087: 'ARZ011' };
const SURVEYS =
  'https://services.dat.noaa.gov/arcgis/rest/services/nws_damageassessmenttoolkit/DamageViewer/FeatureServer';

async function getJSON(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
  return response.json();
}

/** Douglas-Peucker line simplification. The tolerance is in degrees. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points.at(-1);
  const length = Math.hypot(bx - ax, by - ay);
  let worst = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [x, y] = points[i];
    const away = length
      ? Math.abs((by - ay) * x - (bx - ax) * y + bx * ay - by * ax) / length
      : Math.hypot(x - ax, y - ay);
    if (away > worst) {
      worst = away;
      index = i;
    }
  }
  if (worst <= tolerance) return [points[0], points.at(-1)];
  return [
    ...simplify(points.slice(0, index + 1), tolerance).slice(0, -1),
    ...simplify(points.slice(index), tolerance),
  ];
}

const tidy = (points, tolerance, digits) =>
  simplify(points, tolerance).map((pair) => pair.map((v) => Number(v.toFixed(digits))));

/** Rings start and end on the same point, so each is simplified in two halves. */
function tidyRing(ring, tolerance, digits) {
  const half = Math.floor(ring.length / 2);
  return [
    ...tidy(ring.slice(0, half + 1), tolerance, digits).slice(0, -1),
    ...tidy(ring.slice(half), tolerance, digits),
  ];
}

function tidyGeometry(geometry, tolerance, digits) {
  if (geometry.type === 'LineString') {
    return { type: 'LineString', coordinates: tidy(geometry.coordinates, tolerance, digits) };
  }
  const rings = (polygon) => polygon.map((ring) => tidyRing(ring, tolerance, digits));
  return geometry.type === 'Polygon'
    ? { type: 'Polygon', coordinates: rings(geometry.coordinates) }
    : { type: 'MultiPolygon', coordinates: geometry.coordinates.map(rings) };
}

async function counties() {
  const features = await Promise.all(
    Object.entries(COUNTIES).map(async ([code, zone]) => {
      const { geometry, properties } = await getJSON(
        `https://api.weather.gov/zones/county/${code}`,
      );
      return {
        type: 'Feature',
        properties: { code, zone, name: properties.name },
        geometry: tidyGeometry(geometry, 0.0008, 4),
      };
    }),
  );
  return { type: 'FeatureCollection', features };
}

async function tornadoes() {
  const query = (layer, outFields) =>
    `${SURVEYS}/${layer}/query?${new URLSearchParams({
      where:
        "stormdate >= TIMESTAMP '2024-05-25 18:00:00' AND stormdate <= TIMESTAMP '2024-05-27 00:00:00'",
      geometry: '-94.75,36.0,-93.7,36.52',
      geometryType: 'esriGeometryEnvelope',
      inSR: '4326',
      outSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields,
      f: 'geojson',
    })}`;
  const [tracks, areas] = await Promise.all([
    getJSON(query(1, 'efscale,length,width,maxwind,starttime,endtime')),
    getJSON(query(2, 'efscale')),
  ]);
  const features = [
    ...areas.features.map((f) => ({
      type: 'Feature',
      properties: { kind: 'area', ef: f.properties.efscale },
      geometry: tidyGeometry(f.geometry, 0.0002, 5),
    })),
    ...tracks.features.map(({ properties: p, geometry }) => ({
      type: 'Feature',
      properties: {
        kind: 'track',
        ef: p.efscale,
        miles: Number(p.length.toFixed(1)),
        yards: p.width,
        mph: p.maxwind,
        start: p.starttime,
        end: p.endtime,
      },
      geometry: tidyGeometry(geometry, 0, 5),
    })),
  ];
  return {
    type: 'FeatureCollection',
    source: 'National Weather Service Damage Assessment Toolkit, NWS Tulsa survey',
    features,
  };
}

const [countyShapes, tornadoShapes] = await Promise.all([counties(), tornadoes()]);
await Promise.all([
  writeFile(new URL('counties.json', OUT), `${JSON.stringify(countyShapes)}\n`),
  writeFile(new URL('tornadoes-2024.json', OUT), `${JSON.stringify(tornadoShapes)}\n`),
]);
for (const f of countyShapes.features) {
  console.log(f.properties.name, f.geometry.coordinates.flat(1).length, 'points');
}
for (const { properties: p } of tornadoShapes.features.filter(
  (f) => f.properties.kind === 'track',
)) {
  console.log(
    p.ef,
    `${p.miles} mi`,
    `${p.yards} yd`,
    `${p.mph} mph`,
    new Date(p.start).toISOString(),
  );
}
