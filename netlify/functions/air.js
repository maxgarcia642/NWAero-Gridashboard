/**
 * G-02 fix — air-quality proxy (OpenAQ v3).
 *
 * v1 had no air-quality capability of any kind. The API key lives here rather
 * than in the bundle. A key shipped to the browser is a public key.
 *
 * OpenAQ answers in two steps: which monitors are nearby, then the latest
 * reading of each one. v2 looked for the readings in the first answer, which
 * does not hold any, so it always came back empty.
 */

import { CITIES } from '../../src/core/config.js';
import { haversineMiles } from '../../src/core/util.js';
import { answer, askSource, failure, unconfigured } from '../shared/source.js';

const OPENAQ = 'https://api.openaq.org/v3/locations';
const PM25 = '2'; // OpenAQ's number for fine particles in µg/m³.
const RADIUS_METERS = '25000'; // The most OpenAQ allows.
const MONITORS = 4;
const MAX_AGE_MS = 3 * 60 * 60 * 1000;
const TIMEOUT_MS = 4500; // Both steps have to fit into the 12 s the page waits.

/**
 * Only the cities the page offers, written exactly as the page writes them.
 * Every other spelling of a place would be a new entry in Netlify's cache and
 * new requests to OpenAQ, so anybody could use the key up, and the site's
 * budget with it, by asking for places nobody looks at.
 */
function cityAt(params) {
  // Given twice, a value is one more way to spell the same place.
  const once = (name) => (params.getAll(name).length === 1 ? params.get(name) : null);
  const [lat, lon] = [once('lat'), once('lon')];
  return CITIES.find((city) => lat === String(city.lat) && lon === String(city.lon)) ?? null;
}

async function latestReading({ id, name, provider, sensor, miles }, headers) {
  const { results } = await askSource('OpenAQ', `${OPENAQ}/${id}/latest`, {
    headers,
    timeout: TIMEOUT_MS,
  });
  const reading = results?.find(({ sensorsId }) => sensorsId === sensor);
  // Some monitors report a negative number when they are out of order.
  if (typeof reading?.value !== 'number' || reading.value < 0) return null;
  return {
    location: name,
    // OpenAQ collects from others, who are owed the credit: AirNow, for example.
    provider,
    miles,
    value: reading.value,
    observedAt: reading.datetime?.utc ?? null,
  };
}

export default async function handler(request) {
  const city = cityAt(new URL(request.url).searchParams);
  if (!city) {
    return answer({ error: 'lat and lon must be those of a city on this site' }, { status: 400 });
  }
  const { lat, lon } = city;

  const key = process.env.OPENAQ_API_KEY;
  // 503, so that whatever watches the site notices. The page then shows a model
  // estimate and says that it is one.
  if (!key) return unconfigured('OPENAQ_API_KEY');

  const headers = { 'X-API-Key': key };
  const query = new URLSearchParams({
    coordinates: `${lat},${lon}`,
    radius: RADIUS_METERS,
    parameters_id: PM25,
    limit: '100',
  });

  try {
    const { results } = await askSource('OpenAQ', `${OPENAQ}?${query}`, {
      headers,
      timeout: TIMEOUT_MS,
    });
    const nearest = (results ?? [])
      .map(({ id, name, provider, sensors, datetimeLast, coordinates }) => ({
        id,
        name: name ?? null,
        provider: typeof provider?.name === 'string' ? provider.name : null,
        sensor: sensors?.find(({ parameter }) => parameter?.name === 'pm25')?.id,
        lastSeen: Date.parse(datetimeLast?.utc ?? ''),
        miles: haversineMiles(
          { lat, lon },
          { lat: coordinates?.latitude, lon: coordinates?.longitude },
        ),
      }))
      // Monitors that fell silent years ago are still listed.
      .filter(
        ({ sensor, lastSeen, miles }) =>
          sensor && Number.isFinite(miles) && Date.now() - lastSeen < MAX_AGE_MS,
      )
      .sort((a, b) => a.miles - b.miles)
      .slice(0, MONITORS);

    const readings = await Promise.allSettled(
      nearest.map((monitor) => latestReading(monitor, headers)),
    );
    const measurements = readings.flatMap(({ value }) => value ?? []);
    const failed = readings.find(({ status }) => status === 'rejected');
    if (!measurements.length && failed) throw failed.reason;
    // Monitors report once an hour, so ten minutes loses nothing and spares the source.
    return answer({ configured: true, measurements }, { seconds: 600 });
  } catch (error) {
    return failure(error);
  }
}

export const config = { path: '/api/air' };
