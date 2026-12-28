/**
 * The map's fixed layers: base imagery at the bottom, then borders, roads,
 * warnings and names. Live weather and dated photos are slotted in between the
 * base imagery and the borders, just below IMAGERY_TOP.
 */

const BASE_TILES =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
const LABEL_TILES = 'https://tiles.openfreemap.org/planet';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

/** Everything that is a picture goes underneath this layer. */
export const IMAGERY_TOP = 'state-line';

const REGULAR = ['Noto Sans Regular'];
const BOLD = ['Noto Sans Bold'];
const ITALIC = ['Noto Sans Italic'];

const HALO = { 'text-halo-color': 'rgba(6, 2, 20, 0.85)', 'text-halo-width': 1.4 };

const zoomed = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
const classIn = (...names) => ['match', ['get', 'class'], names, true, false];

function nameField(lang) {
  return ['coalesce', ['get', `name:${lang}`], ['get', 'name:latin'], ['get', 'name']];
}

/** "I-49" and "US 412" rather than bare numbers. */
const ROUTE_NUMBER = [
  'match',
  ['get', 'network'],
  'us-interstate',
  ['concat', 'I-', ['get', 'ref']],
  'us-highway',
  ['concat', 'US ', ['get', 'ref']],
  ['get', 'ref'],
];

const empty = () => ({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

export function buildStyle({ lang = 'en', counties }) {
  const name = nameField(lang);
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      base: { type: 'raster', tiles: [BASE_TILES], tileSize: 256, maxzoom: 16 },
      labels: { type: 'vector', url: LABEL_TILES },
      counties: { type: 'geojson', data: counties },
      warnings: empty(),
      motion: empty(),
      tracks: empty(),
      city: empty(),
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#0a0618' } },
      { id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 200 } },

      {
        id: 'state-line',
        type: 'line',
        source: 'labels',
        'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
        paint: {
          'line-color': '#e0e0ff',
          'line-opacity': 0.6,
          'line-width': zoomed(5, 0.8, 10, 1.6),
        },
      },
      {
        id: 'county-line',
        type: 'line',
        source: 'counties',
        maxzoom: 14,
        paint: {
          'line-color': '#00f5ff',
          'line-opacity': zoomed(6, 0.75, 11, 0.45, 14, 0.15),
          'line-width': zoomed(6, 1.1, 11, 1.6),
        },
      },
      {
        id: 'road-case',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 7,
        maxzoom: 15,
        filter: classIn('motorway', 'trunk', 'primary'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#060214',
          'line-opacity': zoomed(7, 0.35, 12, 0.5, 15, 0),
          'line-width': zoomed(7, 1.8, 12, 4.5),
        },
      },
      {
        id: 'road-line',
        type: 'line',
        source: 'labels',
        'source-layer': 'transportation',
        minzoom: 7,
        maxzoom: 15,
        filter: classIn('motorway', 'trunk', 'primary'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'class'], 'motorway', '#ffd59e', '#f4f1ff'],
          'line-opacity': zoomed(7, 0.55, 12, 0.65, 15, 0),
          'line-width': zoomed(7, 0.8, 12, 2),
        },
      },

      // Official warnings are solid and outlined. Whole-county alerts are dashed.
      {
        id: 'warning-fill',
        type: 'fill',
        source: 'warnings',
        filter: ['get', 'exact'],
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 },
      },
      {
        id: 'warning-case',
        type: 'line',
        source: 'warnings',
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': '#060214',
          'line-opacity': 0.8,
          'line-width': ['match', ['get', 'kind'], 'tornado', 7, 5],
        },
      },
      {
        id: 'warning-line',
        type: 'line',
        source: 'warnings',
        filter: ['get', 'exact'],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['match', ['get', 'kind'], 'tornado', 3.5, 2.2],
        },
      },
      {
        id: 'zone-line',
        type: 'line',
        source: 'warnings',
        filter: ['!', ['get', 'exact']],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 2.2, 'line-dasharray': [2.5, 2] },
      },
      {
        id: 'motion-line',
        type: 'line',
        source: 'motion',
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [1, 1.8] },
      },
      {
        id: 'motion-point',
        type: 'circle',
        source: 'motion',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': ['match', ['get', 'step'], 0, 5, 3.5],
          'circle-color': ['match', ['get', 'step'], 0, '#ffffff', '#060214'],
          'circle-stroke-color': ['match', ['get', 'step'], 0, '#060214', '#ffffff'],
          'circle-stroke-width': 1.8,
        },
      },

      // Surveyed tornado paths, shown only with the before-and-after pictures.
      {
        id: 'track-area',
        type: 'line',
        source: 'tracks',
        filter: ['==', ['get', 'kind'], 'area'],
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.75, 'line-width': 1.4 },
      },
      {
        id: 'track-line',
        type: 'line',
        source: 'tracks',
        filter: ['==', ['get', 'kind'], 'track'],
        paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [2, 2] },
      },

      {
        id: 'city-ring',
        type: 'circle',
        source: 'city',
        maxzoom: 13,
        paint: {
          'circle-radius': 6,
          'circle-color': 'rgba(0, 0, 0, 0)',
          'circle-stroke-color': '#ff6ec7',
          'circle-stroke-width': 2.5,
        },
      },

      {
        id: 'names-water',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'water_name',
        minzoom: 9,
        layout: { 'text-field': name, 'text-font': ITALIC, 'text-size': 11, 'text-max-width': 7 },
        paint: { 'text-color': '#b5e3ff', ...HALO },
      },
      {
        id: 'names-street',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'transportation_name',
        minzoom: 13,
        filter: ['has', 'name'],
        layout: {
          'symbol-placement': 'line',
          'text-field': name,
          'text-font': REGULAR,
          'text-size': zoomed(13, 10.5, 17, 13),
        },
        paint: { 'text-color': '#ffffff', ...HALO },
      },
      {
        id: 'names-route',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'transportation_name',
        minzoom: 8,
        filter: ['all', ['has', 'ref'], classIn('motorway', 'trunk', 'primary')],
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 320,
          'text-rotation-alignment': 'viewport',
          'text-field': ROUTE_NUMBER,
          'text-font': BOLD,
          'text-size': 10.5,
        },
        paint: { 'text-color': '#ffe3b8', ...HALO },
      },
      {
        id: 'names-airport',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'aerodrome_label',
        minzoom: 9.5,
        filter: ['has', 'iata'],
        layout: {
          'text-field': ['concat', '✈ ', ['get', 'iata']],
          'text-font': BOLD,
          'text-size': 11,
        },
        paint: { 'text-color': '#c8f7ff', ...HALO },
      },
      {
        id: 'names-place',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'place',
        minzoom: 10,
        filter: classIn('village', 'suburb', 'neighbourhood', 'hamlet'),
        layout: {
          'text-field': name,
          'text-font': REGULAR,
          'text-size': zoomed(10, 10.5, 15, 13.5),
          'text-max-width': 7,
          'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
        },
        paint: { 'text-color': '#e0e0ff', ...HALO },
      },
      {
        id: 'names-city',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'place',
        filter: classIn('city', 'town'),
        layout: {
          'text-field': name,
          'text-font': BOLD,
          'text-size': zoomed(5, ['match', ['get', 'class'], 'city', 11, 9.5], 12, [
            'match',
            ['get', 'class'],
            'city',
            17,
            14.5,
          ]),
          'text-max-width': 8,
          'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
        },
        paint: { 'text-color': '#ffffff', ...HALO },
      },
      {
        id: 'names-state',
        type: 'symbol',
        source: 'labels',
        'source-layer': 'place',
        maxzoom: 8,
        filter: classIn('state'),
        layout: {
          'text-field': name,
          'text-font': BOLD,
          'text-size': 13,
          'text-transform': 'uppercase',
          'text-letter-spacing': 0.18,
        },
        paint: { 'text-color': 'rgba(224, 224, 255, 0.8)', ...HALO },
      },
      {
        id: 'warning-name',
        type: 'symbol',
        source: 'warnings',
        filter: ['any', ['get', 'exact'], ['==', ['get', 'named'], true]],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': BOLD,
          'text-size': zoomed(6, 10.5, 10, 13),
          'text-max-width': 9,
          'symbol-sort-key': ['get', 'order'],
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#060214', 'text-halo-width': 2 },
      },
      {
        id: 'motion-name',
        type: 'symbol',
        source: 'motion',
        minzoom: 7.5,
        filter: ['has', 'label'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': BOLD,
          'text-size': 11,
          'text-anchor': 'left',
          'text-offset': [0.8, 0],
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#060214', 'text-halo-width': 2 },
      },
      {
        id: 'track-name',
        type: 'symbol',
        source: 'tracks',
        filter: ['==', ['get', 'kind'], 'track'],
        layout: {
          'symbol-placement': 'line-center',
          'text-field': ['get', 'ef'],
          'text-font': BOLD,
          'text-size': 14,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#060214', 'text-halo-width': 2 },
      },
    ],
  };
}

/** Layers the "Names and roads" switch turns on and off. */
export function isNameLayer(id) {
  return id.startsWith('names-') || id.startsWith('road-');
}

/** Layers the "Warnings" switch turns on and off. */
export function isWarningLayer(id) {
  return id.startsWith('warning-') || id.startsWith('motion-') || id === 'zone-line';
}
