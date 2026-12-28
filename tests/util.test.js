/**
 * Unit tests for src/core/util.js.
 *
 * v1 had devDependencies: {} and zero tests. Every function tested here
 * existed in v1 as untested inline code, and three of them were wrong.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apparentTemperature,
  aqiBand,
  cToF,
  degreesToCompass,
  dewpointBand,
  escapeHTML,
  fmt,
  haversineMiles,
  heatIndexF,
  kmhToMph,
  mmss,
  mToMi,
  paToInHg,
  pm25ToAQI,
  readJSON,
  windChillF,
  writeJSON,
} from '../src/core/util.js';

describe('unit conversion', () => {
  it('converts Celsius to Fahrenheit', () => {
    expect(cToF(0)).toBeCloseTo(32, 6);
    expect(cToF(100)).toBeCloseTo(212, 6);
    expect(cToF(-40)).toBeCloseTo(-40, 6);
  });

  it('returns null rather than a placeholder string for absent data', () => {
    // v1 returned the literal '--', which then failed its own
    // `typeof x === 'number'` guards and silently skipped downstream math.
    for (const fn of [cToF, kmhToMph, mToMi, paToInHg]) {
      expect(fn(null)).toBeNull();
      expect(fn(undefined)).toBeNull();
      expect(fn(NaN)).toBeNull();
      expect(fn('72')).toBeNull();
    }
  });

  it('distinguishes zero from absent', () => {
    expect(kmhToMph(0)).toBe(0);
    expect(kmhToMph(null)).toBeNull();
  });

  it('converts km/h to mph and metres to miles', () => {
    expect(kmhToMph(100)).toBeCloseTo(62.1371, 3);
    expect(mToMi(1609.344)).toBeCloseTo(1, 6);
    expect(paToInHg(101325)).toBeCloseTo(29.9213, 3);
  });
});

describe('formatting', () => {
  it('renders an em dash for null', () => {
    expect(fmt(null)).toBe('\u2014');
    expect(fmt(undefined)).toBe('\u2014');
    expect(fmt(NaN)).toBe('\u2014');
  });
  it('respects digits and suffix', () => {
    expect(fmt(72.456, 1, '\u00B0F')).toBe('72.5\u00B0F');
    expect(fmt(0, 0)).toBe('0');
  });
  it('formats mm:ss with zero padding', () => {
    expect(mmss(300)).toBe('5:00');
    expect(mmss(65)).toBe('1:05');
    expect(mmss(-5)).toBe('0:00');
  });
});

describe('compass', () => {
  it('maps cardinal degrees', () => {
    expect(degreesToCompass(0)).toBe('N');
    expect(degreesToCompass(90)).toBe('E');
    expect(degreesToCompass(180)).toBe('S');
    expect(degreesToCompass(270)).toBe('W');
  });
  it('wraps at 360 and handles negatives', () => {
    // v1 used dirs[Math.round(deg / 22.5) % 16], which returns undefined
    // for a negative bearing because the JS % operator keeps the sign.
    expect(degreesToCompass(360)).toBe('N');
    expect(degreesToCompass(-90)).toBe('W');
    expect(degreesToCompass(720)).toBe('N');
  });
  it('returns an em dash for missing data', () => {
    expect(degreesToCompass(null)).toBe('\u2014');
  });
});

describe('haversine', () => {
  it('returns zero for identical points', () => {
    expect(haversineMiles({ lat: 36.1, lon: -94.1 }, { lat: 36.1, lon: -94.1 })).toBe(0);
  });
  it('measures Fayetteville to Bentonville at roughly 22 miles', () => {
    const d = haversineMiles({ lat: 36.0649, lon: -94.1618 }, { lat: 36.3729, lon: -94.2088 });
    expect(d).toBeGreaterThan(20);
    expect(d).toBeLessThan(24);
  });
  it('is symmetric', () => {
    const a = { lat: 36.0649, lon: -94.1618 };
    const b = { lat: 36.3729, lon: -94.2088 };
    expect(haversineMiles(a, b)).toBeCloseTo(haversineMiles(b, a), 9);
  });
});

describe('heat index', () => {
  it('returns null below the NWS applicability threshold', () => {
    expect(heatIndexF(70, 50)).toBeNull();
  });

  it('applies the low-humidity adjustment that v1 omitted', () => {
    // v1 ran the bare Rothfusz regression whenever T >= 80, with no
    // Steadman screen and neither adjustment term. At 96degF / 10% RH the
    // unadjusted regression overstates the index by several degrees.
    const hi = heatIndexF(96, 10);
    expect(hi).not.toBeNull();
    const unadjusted =
      -42.379 +
      2.04901523 * 96 +
      10.14333127 * 10 -
      0.22475541 * 96 * 10 -
      0.00683783 * 96 * 96 -
      0.05481717 * 10 * 10 +
      0.00122874 * 96 * 96 * 10 +
      0.00085282 * 96 * 10 * 10 -
      0.00000199 * 96 * 96 * 10 * 10;
    expect(hi).toBeLessThan(unadjusted);
  });

  it('applies the high-humidity adjustment', () => {
    expect(heatIndexF(84, 92)).toBeGreaterThan(84);
  });

  it('matches the published NWS chart value for 90F/70RH', () => {
    // NWS heat index chart reads 106degF at 90degF / 70% RH.
    expect(Math.round(heatIndexF(90, 70))).toBe(106);
  });

  it('matches the published NWS chart value for 100F/40RH', () => {
    // NWS chart reads 109degF. This point sits outside both adjustment
    // windows, so it isolates the base regression from the corrections.
    expect(Math.round(heatIndexF(100, 40))).toBe(109);
  });

  it('returns null for missing inputs', () => {
    expect(heatIndexF(null, 50)).toBeNull();
    expect(heatIndexF(90, null)).toBeNull();
  });
});

describe('wind chill', () => {
  it('respects the NWS validity domain', () => {
    expect(windChillF(60, 20)).toBeNull(); // too warm
    expect(windChillF(20, 2)).toBeNull(); // wind too light
  });
  it('matches the published value for 20F/20mph', () => {
    expect(windChillF(20, 20)).toBeCloseTo(4, 0);
  });
});

describe('apparent temperature', () => {
  it('prefers heat index in hot conditions', () => {
    expect(apparentTemperature(95, 70, 5).key).toBe('heatIndex');
  });
  it('prefers wind chill in cold conditions', () => {
    expect(apparentTemperature(20, 60, 20).key).toBe('windChill');
  });
  it('returns null when neither applies', () => {
    expect(apparentTemperature(65, 50, 5)).toBeNull();
  });
});

describe('dewpoint bands', () => {
  it('classifies across the range', () => {
    expect(dewpointBand(45)).toBe('comfortable');
    expect(dewpointBand(60)).toBe('sticky');
    expect(dewpointBand(67)).toBe('oppressive');
    expect(dewpointBand(75)).toBe('miserable');
  });
  it('handles missing data', () => {
    expect(dewpointBand(null)).toBe('unknown');
  });
});

describe('PM2.5 to AQI', () => {
  it('maps the good band', () => {
    const r = pm25ToAQI(5);
    expect(r.aqi).toBeGreaterThan(0);
    expect(r.aqi).toBeLessThanOrEqual(50);
    expect(r.key).toBe('good');
  });
  it('maps the moderate band using the 2024 revised breakpoint', () => {
    expect(pm25ToAQI(20).key).toBe('moderate');
  });
  it('maps unhealthy-for-sensitive-groups', () => {
    expect(pm25ToAQI(40).key).toBe('usg');
  });
  it.each([
    [0, 0],
    [9.0, 50],
    [9.05, 50], // The second decimal is dropped, not rounded.
    [9.1, 51],
    [35.45, 100],
    [35.5, 101],
    [55.4, 150],
    [55.5, 151],
    [125.4, 200],
    [125.5, 201],
    [225.4, 300],
    [225.5, 301],
    [300, 449],
    [325.4, 500],
  ])('gives %s ug/m3 an index of %s, as the EPA table does', (concentration, aqi) => {
    expect(pm25ToAQI(concentration).aqi).toBe(aqi);
  });
  it('keeps rising above 500, and says that the scale has ended', () => {
    expect(pm25ToAQI(325.4).beyondScale).toBe(false);
    expect(pm25ToAQI(325.5)).toMatchObject({ key: 'hazardous', beyondScale: true });
    expect(pm25ToAQI(600).aqi).toBe(1047);
  });
  it.each([null, undefined, '', 'n/a', -1, Number.NaN])('rejects %s', (value) => {
    expect(pm25ToAQI(value)).toBeNull();
  });
  it('finds the band of an index that was worked out elsewhere', () => {
    expect([0, 50, 51, 150, 151, 201, 301, 900].map(aqiBand)).toEqual([
      'good',
      'good',
      'moderate',
      'usg',
      'unhealthy',
      'very',
      'hazardous',
      'hazardous',
    ]);
  });
});

describe('escapeHTML', () => {
  it('neutralises tags and quotes', () => {
    expect(escapeHTML('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(escapeHTML('a" onload="x')).toBe('a&quot; onload=&quot;x');
    expect(escapeHTML("it's")).toBe('it&#39;s');
  });
  it('handles null safely', () => {
    expect(escapeHTML(null)).toBe('');
  });
});

describe('storage guards', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('round-trips a value', () => {
    writeJSON('k', { a: 1 });
    expect(readJSON('k', null)).toEqual({ a: 1 });
  });

  it('returns the fallback for a missing key', () => {
    expect(readJSON('absent', 'fb')).toBe('fb');
  });

  it('recovers from corrupt JSON instead of throwing', () => {
    // v1 parsed localStorage at module top level with no try/catch. One
    // corrupt entry threw before any code ran and the page was blank.
    localStorage.setItem('bad', '{not json');
    expect(() => readJSON('bad', [])).not.toThrow();
    expect(readJSON('bad', [])).toEqual([]);
    expect(localStorage.getItem('bad')).toBeNull(); // self-heals
  });

  it('reports failure instead of throwing when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(writeJSON('k', { a: 1 })).toBe(false);
  });
});
