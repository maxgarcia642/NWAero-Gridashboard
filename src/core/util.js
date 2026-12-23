/**
 * NWAero — utilities.
 *
 * Every function here is pure and unit-tested in tests/util.test.js. v1 had
 * these same calculations inline and untested; two of them were wrong.
 */

/* ------------------------------------------------------------------ *
 * Storage — v1 called JSON.parse(localStorage.getItem(...)) at module
 * top level with no try/catch. One corrupt entry threw before any code
 * ran and the entire dashboard was blank with a console error. Guarded.
 * ------------------------------------------------------------------ */

export function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      /* private mode */
    }
    return fallback;
  }
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // quota exceeded or Safari private mode
  }
}

/* ------------------------------------------------------------------ *
 * Escaping. v1 interpolated feed strings straight into innerHTML,
 * including into a title="${desc}" attribute — a stored-XSS path from
 * any upstream feed value containing a quote or a tag.
 * ------------------------------------------------------------------ */

export function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function mmss(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ *
 * Unit conversion. NWS returns SI: degC, km/h, metres, pascals.
 * Each returns null (not the string '--') for absent data so callers
 * can distinguish "no reading" from "zero". v1 conflated the two by
 * assigning the literal '--', which then failed its own
 * `typeof x === 'number'` guards and silently skipped the heat-index
 * and dew-depression calculations.
 * ------------------------------------------------------------------ */

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function cToF(c) {
  const v = num(c);
  return v === null ? null : (v * 9) / 5 + 32;
}
export function kmhToMph(k) {
  const v = num(k);
  return v === null ? null : v * 0.621371;
}
export function mToMi(m) {
  const v = num(m);
  return v === null ? null : v / 1609.344;
}
export function paToInHg(p) {
  const v = num(p);
  return v === null ? null : v / 3386.389;
}

export function fmt(value, digits = 0, suffix = '') {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${Number(value).toFixed(digits)}${suffix}`;
}

/* ------------------------------------------------------------------ *
 * Geodesy.
 * ------------------------------------------------------------------ */

const rad = (deg) => (deg * Math.PI) / 180;

export function haversineMiles(a, b) {
  const R = 3958.7613; // IUGG mean Earth radius, miles. v1 used 3959.
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const COMPASS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
];

export function degreesToCompass(deg) {
  const v = num(deg);
  if (v === null) return '—';
  return COMPASS[Math.round((((v % 360) + 360) % 360) / 22.5) % 16];
}

/* ------------------------------------------------------------------ *
 * Meteorological indices.
 *
 * v1's heat index applied the full Rothfusz regression unconditionally
 * whenever T >= 80, omitting both the Steadman screening step and the
 * two NWS adjustment terms. That overstates the index by up to ~5degF in
 * the low-humidity/high-temperature corner that Arkansas actually sees
 * in August. Corrected to the published NWS algorithm.
 * ------------------------------------------------------------------ */

export function heatIndexF(tempF, rhPct) {
  const T = num(tempF),
    R = num(rhPct);
  if (T === null || R === null) return null;

  // Steadman screening average — NWS applies the regression only if this
  // simple form reaches 80degF.
  const simple = 0.5 * (T + 61 + (T - 68) * 1.2 + R * 0.094);
  if ((simple + T) / 2 < 80) return null;

  let hi =
    -42.379 +
    2.04901523 * T +
    10.14333127 * R -
    0.22475541 * T * R -
    0.00683783 * T * T -
    0.05481717 * R * R +
    0.00122874 * T * T * R +
    0.00085282 * T * R * R -
    0.00000199 * T * T * R * R;

  if (R < 13 && T >= 80 && T <= 112) {
    hi -= ((13 - R) / 4) * Math.sqrt((17 - Math.abs(T - 95)) / 17);
  } else if (R > 85 && T >= 80 && T <= 87) {
    hi += ((R - 85) / 10) * ((87 - T) / 5);
  }
  return hi;
}

export function windChillF(tempF, windMph) {
  const T = num(tempF),
    W = num(windMph);
  if (T === null || W === null) return null;
  if (T > 50 || W < 3) return null; // NWS validity domain
  const w16 = W ** 0.16;
  return 35.74 + 0.6215 * T - 35.75 * w16 + 0.4275 * T * w16;
}

export function apparentTemperature(tempF, rhPct, windMph) {
  const hi = heatIndexF(tempF, rhPct);
  if (hi !== null) return { key: 'heatIndex', value: hi };
  const wc = windChillF(tempF, windMph);
  if (wc !== null) return { key: 'windChill', value: wc };
  return null;
}

export function dewpointBand(dewF) {
  const v = num(dewF);
  if (v === null) return 'unknown';
  if (v < 55) return 'comfortable';
  if (v < 65) return 'sticky';
  if (v < 70) return 'oppressive';
  return 'miserable';
}

/**
 * EPA AQI from PM2.5 in ug/m3, using the breakpoints of the 2024 rule (40 CFR
 * 58, Appendix G). v1 had no air-quality capability at all (gap G-02).
 *
 * The top of the scale is 325.4, not the 500.4 of the older table. Above it the
 * last line simply continues, as the rule says, so heavy smoke is not reported
 * as if it had stopped getting worse.
 */
const PM25_BREAKPOINTS = [
  { cLo: 0.0, cHi: 9.0, iLo: 0, iHi: 50, key: 'good' },
  { cLo: 9.1, cHi: 35.4, iLo: 51, iHi: 100, key: 'moderate' },
  { cLo: 35.5, cHi: 55.4, iLo: 101, iHi: 150, key: 'usg' },
  { cLo: 55.5, cHi: 125.4, iLo: 151, iHi: 200, key: 'unhealthy' },
  { cLo: 125.5, cHi: 225.4, iLo: 201, iHi: 300, key: 'very' },
  { cLo: 225.5, cHi: 325.4, iLo: 301, iHi: 500, key: 'hazardous' },
];

export function pm25ToAQI(concentration) {
  const raw = num(concentration);
  if (raw === null || raw < 0) return null;
  // The rule drops the second decimal; it does not round it.
  const c = Math.trunc(raw * 10) / 10;
  const band = PM25_BREAKPOINTS.find((b) => c <= b.cHi) ?? PM25_BREAKPOINTS.at(-1);
  const aqi = ((band.iHi - band.iLo) / (band.cHi - band.cLo)) * (c - band.cLo) + band.iLo;
  return { aqi: Math.round(aqi), key: band.key, beyondScale: c > 325.4 };
}

/** The band for an index that somebody else already worked out. */
export function aqiBand(aqi) {
  return (PM25_BREAKPOINTS.find((b) => Math.round(aqi) <= b.iHi) ?? PM25_BREAKPOINTS.at(-1)).key;
}
