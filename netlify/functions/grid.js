/**
 * G-03 fix — SPP grid conditions via EIA-930.
 *
 * The product is called NWA GRID. v1 contained no grid data whatsoever;
 * the only occurrence of "grid" in its source was CSS Grid. Arkansas sits
 * in the Southwest Power Pool footprint, which ordered power cuts for the
 * first time in its history during Winter Storm Uri in February 2021. A
 * dashboard carrying this name should be able to show SPP demand when that
 * happens again.
 *
 * EIA-930 hourly operating data is the neutral source of record.
 */

import { answer, askSource, failure, unconfigured } from '../shared/source.js';

const EIA = 'https://api.eia.gov/v2/electricity/rto/region-data/data/';

/** EIA writes hours in UTC as "2026-12-23T05", which a browser would take for local time. */
const asTime = (period) => (/^\d{4}-\d\d-\d\dT\d\d$/.test(period) ? `${period}:00Z` : null);

export default async function handler(request) {
  // The page asks without parameters. Netlify keeps a copy of its own for each
  // lat and lon in an address, so every new value would be one more request to
  // EIA for the same 48 hours, and anybody could use the key up by counting.
  if (request && new URL(request.url).search) {
    return answer({ error: 'this address takes no parameters' }, { status: 400 });
  }

  const key = process.env.EIA_API_KEY;
  // 503, so that whatever watches the site notices. The page reads the reason and
  // says what is missing instead of calling it an outage.
  if (!key) return unconfigured('EIA_API_KEY');

  const query = new URLSearchParams({
    api_key: key,
    frequency: 'hourly',
    'data[0]': 'value',
    'facets[respondent][]': 'SWPP', // Southwest Power Pool
    'facets[type][]': 'D', // Demand
    'sort[0][column]': 'period',
    'sort[0][direction]': 'desc',
    length: '48',
  });

  try {
    const body = await askSource('EIA', `${EIA}?${query}`);
    const series = (body?.response?.data ?? [])
      // Values arrive as text. An hour nobody reported must not turn into 0 MW.
      .map(({ period, value }) => ({
        time: asTime(period),
        megawatts: value ? Number(value) : Number.NaN,
      }))
      .filter(({ time, megawatts }) => time && megawatts > 0)
      .reverse();
    return answer({ series }, { seconds: 600 });
  } catch (error) {
    return failure(error);
  }
}

export const config = { path: '/api/grid' };
