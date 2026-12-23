/**
 * NWAero Grid Dashboard — configuration
 *
 * v1 kept two different "home" coordinates (36.1867/-94.1288 in CONFIG,
 * 36.0649/-94.1618 in the NWS forecast links) and hardcoded a single station.
 * Both are fixed here: one coordinate source of truth, four cities.
 */

/**
 * "county" and "zone" are the codes the weather service puts on alerts that
 * cover a whole county instead of a drawn area.
 */
export const CITIES = [
  {
    id: 'fay',
    name: 'Fayetteville',
    station: 'KFYV',
    county: 'ARC143',
    zone: 'ARZ010',
    lat: 36.0649,
    lon: -94.1618,
  },
  {
    id: 'spr',
    name: 'Springdale',
    station: 'KASG',
    county: 'ARC143',
    zone: 'ARZ010',
    lat: 36.1867,
    lon: -94.1288,
  },
  {
    id: 'rog',
    name: 'Rogers',
    station: 'KROG',
    county: 'ARC007',
    zone: 'ARZ001',
    lat: 36.372,
    lon: -94.1069,
  },
  {
    id: 'ben',
    name: 'Bentonville',
    station: 'KVBT',
    county: 'ARC007',
    zone: 'ARZ001',
    lat: 36.3729,
    lon: -94.2088,
  },
];

/** Airports that report the weather, used when a city's own one falls silent. */
export const STATIONS = [
  { id: 'KFYV', name: 'Drake Field', lat: 36.0103, lon: -94.1678 },
  { id: 'KASG', name: 'Springdale Municipal Airport', lat: 36.1833, lon: -94.1167 },
  { id: 'KROG', name: 'Rogers Executive Airport', lat: 36.3667, lon: -94.1 },
  { id: 'KVBT', name: 'Bentonville Municipal Airport', lat: 36.35, lon: -94.2167 },
  { id: 'KXNA', name: 'Northwest Arkansas National Airport', lat: 36.2898, lon: -94.3114 },
  { id: 'KSLG', name: 'Smith Field, Siloam Springs', lat: 36.2, lon: -94.4833 },
];

/** Benton, Washington, Carroll and Madison County, by county and by forecast zone. */
const ALERT_AREAS = [
  'ARC007',
  'ARC143',
  'ARC015',
  'ARC087',
  'ARZ001',
  'ARZ010',
  'ARZ002',
  'ARZ011',
];

export const CONFIG = {
  /** api.weather.gov is CORS-enabled and needs no proxy. */
  NWS_API_BASE: 'https://api.weather.gov',
  ALERTS_URL: `https://api.weather.gov/alerts/active?zone=${ALERT_AREAS.join(',')}`,

  /** Shown only where the map itself cannot run. One still picture, so nothing moves by itself. */
  RADAR_STILL: 'https://radar.weather.gov/ridge/standard/KSRX_0.gif',

  /** The map waits for a press before it loads. For days when the hosting budget runs low. */
  MAP_ON_REQUEST: false,

  /** Same-origin functions, because these sources need a key that must stay secret. */
  PROXY_AIR: '/api/air',
  PROXY_GRID: '/api/grid',

  /** Air-quality model, used when no monitor nearby has a recent reading. */
  AIR_MODEL: 'https://air-quality-api.open-meteo.com/v1/air-quality',

  /** Default view; overridden by the persisted user selection. */
  DEFAULT_CITY: 'spr',

  /**
   * A city is not a point. An alert whose edge comes this close to the center
   * is treated as covering the city, because it reaches into the city limits.
   */
  CITY_RADIUS_MILES: 4,

  /** Airports report about once an hour, so anything older than this is late. */
  MAX_READING_AGE_MS: 80 * 60 * 1000,

  /**
   * v1 polled a third-party site every 30s with no backoff, no jitter and no
   * abort — from every open tab. These intervals are deliberately slower and
   * the scheduler adds jitter plus exponential backoff on failure.
   */
  REFRESH: {
    alerts: 60 * 1000,
    weather: 5 * 60 * 1000,
    air: 10 * 60 * 1000,
    grid: 10 * 60 * 1000,
  },

  /** Per-request ceiling. v1 had none, so hung sockets stacked up. */
  FETCH_TIMEOUT_MS: 12_000,

  /**
   * Alerts get more time. The weather service has taken 13 seconds to list them,
   * and giving up earlier would only mean starting over.
   */
  ALERT_TIMEOUT_MS: 30_000,

  /** After this long, a panel says that its source is slow. */
  SLOW_AFTER_MS: 5000,

  /** Longest wait between two tries while a source is down. */
  MAX_BACKOFF_MS: 5 * 60 * 1000,

  STORAGE_KEYS: {
    city: 'nwaero.city',
    lang: 'nwaero.lang',
    sound: 'nwaero.sound',
  },
};

export function cityById(id) {
  return CITIES.find((c) => c.id === id) ?? CITIES.find((c) => c.id === CONFIG.DEFAULT_CITY);
}
