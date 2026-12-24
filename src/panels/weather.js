/**
 * Weather panel — NWS observations.
 *
 * api.weather.gov is CORS-enabled and needs no proxy. This is the one
 * feed v1 got structurally right; the fixes here are the forbidden
 * User-Agent header, the null-versus-'--' conflation, and the heat-index
 * algorithm.
 *
 * Small airports go quiet for hours, or send a report without a temperature.
 * When that happens the nearest airport with a fresh report steps in, and the
 * panel says so.
 */

import { CONFIG, STATIONS } from '../core/config.js';
import { $, renderSource, setText } from '../core/dom.js';
import { FetchError, fetchWithMeta } from '../core/net.js';
import {
  apparentTemperature,
  cToF,
  dewpointBand,
  fmt,
  haversineMiles,
  kmhToMph,
  mToMi,
  paToInHg,
} from '../core/util.js';
import { ago, clockTimeAndDay, compass } from '../i18n/format.js';
import { getLanguage, t } from '../i18n/index.js';
import { skyInSpanish } from './sky-words.js';

const stationById = (id) => STATIONS.find((station) => station.id === id);

/**
 * The weather service's own forecast page for a city. This panel shows what is
 * happening now. What comes next is the forecaster's to say.
 */
export const forecastPage = ({ lat, lon }) =>
  `https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`;

export function readObservation(p, station) {
  const tempF = cToF(p.temperature?.value);
  const dewF = cToF(p.dewpoint?.value);
  const windMph = kmhToMph(p.windSpeed?.value);
  const humidity = typeof p.relativeHumidity?.value === 'number' ? p.relativeHumidity.value : null;
  return {
    station,
    observedAt: Date.parse(p.timestamp ?? '') || null,
    conditions: p.textDescription || null,
    tempF,
    dewF,
    windMph,
    gustMph: kmhToMph(p.windGust?.value),
    humidity,
    windDir: p.windDirection?.value ?? null,
    visibilityMi: mToMi(p.visibility?.value),
    pressureInHg: paToInHg(p.barometricPressure?.value),
    // v1 computed this only when both values passed a typeof-number check
    // that its own '--' fallback guaranteed would fail on missing data.
    dewDepression: tempF !== null && dewF !== null ? tempF - dewF : null,
    apparent: apparentTemperature(tempF, humidity, windMph),
  };
}

/** A report without humidity leaves half the panel empty, so it counts as ten miles farther. */
const reach = ({ miles, humidity }) => miles + (humidity === null ? 10 : 0);

/** The newest report that includes a temperature, or null. */
async function newestReading(station, signal) {
  const url = `${CONFIG.NWS_API_BASE}/stations/${station.id}/observations?limit=4`;
  const { data, savedAt } = await fetchWithMeta(url, { signal });
  const reading = (data?.features ?? [])
    .map(({ properties }) => readObservation(properties ?? {}, station))
    .filter(({ tempF, observedAt }) => tempF !== null && observedAt !== null)
    .sort((a, b) => b.observedAt - a.observedAt)[0];
  return reading ? { ...reading, savedAt } : null;
}

export async function loadWeather(city, signal) {
  const now = Date.now();
  const isFresh = (reading) => reading && now - reading.observedAt <= CONFIG.MAX_READING_AGE_MS;

  const home = stationById(city.station);
  let failure = null;
  const own = await newestReading(home, signal).catch((error) => {
    failure = error;
    return null;
  });
  signal?.throwIfAborted();
  if (isFresh(own)) return { ...own, city, stale: false };

  const others = await Promise.all(
    STATIONS.filter((station) => station !== home).map(async (station) => {
      const reading = await newestReading(station, signal).catch(() => null);
      return reading && { ...reading, miles: haversineMiles(city, station) };
    }),
  );
  signal?.throwIfAborted();

  const nearby = others.filter(Boolean).sort((a, b) => reach(a) - reach(b));
  const substitute = nearby.find(isFresh);
  if (substitute) {
    return {
      ...substitute,
      city,
      stale: false,
      insteadOf: { station: home, last: own?.observedAt ?? null },
    };
  }
  const newest = [own, ...nearby].filter(Boolean).sort((a, b) => b.observedAt - a.observedAt)[0];
  if (!newest) throw failure ?? new FetchError('No station reported a temperature');
  return { ...newest, city, stale: true };
}

function conditionsText(text) {
  if (!text) return { text: t('weather.notReported') };
  if (getLanguage() !== 'es') return { text };
  const spanish = skyInSpanish(text);
  return spanish ? { text: spanish } : { text, lang: 'en' };
}

function notice(obs) {
  if (obs.insteadOf) {
    const { station, last } = obs.insteadOf;
    return t(last ? 'weather.substitute' : 'weather.substituteNone', {
      own: station.name,
      age: last && ago(last),
      name: obs.station.name,
      miles: fmt(obs.miles, 0),
    });
  }
  return obs.stale ? t('weather.old') : '';
}

function showNotice(text) {
  const node = $('#wxNotice');
  node.textContent = text;
  node.hidden = !text;
}

const SOURCE = () => t('source.nws');

export function renderWeather(obs, failed = false) {
  setText('#wxTemp', fmt(obs.tempF, 0));
  const { text, lang } = conditionsText(obs.conditions);
  const sky = setText('#wxConditions', text);
  if (lang) sky.lang = lang;
  else sky.removeAttribute('lang');

  setText(
    '#wxApparent',
    obs.apparent ? t(`weather.${obs.apparent.key}`, { value: fmt(obs.apparent.value, 0) }) : '',
  );

  const band = dewpointBand(obs.dewF);
  const dewNode = setText('#wxDewpoint', fmt(obs.dewF, 0, '°F'));
  dewNode.className = `dewpoint-${band}`;
  dewNode.title = band === 'unknown' ? '' : t(`dewpoint.${band}`);

  const details = [
    ['#wxWind', fmt(obs.windMph, 0, ' mph')],
    // v1 printed "None" for a missing gust, conflating "no gust reported"
    // with "gusts measured at zero". An em dash says only what is known.
    ['#wxGusts', fmt(obs.gustMph, 0, ' mph')],
    ['#wxHumidity', fmt(obs.humidity, 0, '%')],
    ['#wxVisibility', fmt(obs.visibilityMi, 1, ' mi')],
    ['#wxPressure', fmt(obs.pressureInHg, 2, ' inHg')],
    ['#wxWindDir', compass(obs.windDir)],
    ['#wxDewDepression', fmt(obs.dewDepression, 0, '°F')],
  ];
  for (const [selector, value] of details) setText(selector, value);

  renderSource(
    '#wxObservedAt',
    `${SOURCE()}, ${obs.station.name} (${obs.station.id})`,
    obs.observedAt,
    failed || obs.stale,
  );
  showNotice(notice(obs));
}

/** Every number that a reading fills in, the dewpoint aside. */
const NUMBERS = [
  '#wxTemp',
  '#wxWind',
  '#wxGusts',
  '#wxHumidity',
  '#wxVisibility',
  '#wxPressure',
  '#wxWindDir',
  '#wxDewDepression',
];

/** A dash for every number, and one line that says why there is no reading. */
function showNoReading(key) {
  for (const node of NUMBERS) setText(node, '—');
  // Its colour and its hint belonged to the reading before.
  const dew = setText('#wxDewpoint', '—');
  dew.className = 'dewpoint-unknown';
  dew.title = '';
  setText('#wxApparent', '');
  // The sky of that reading may have been left in English, and marked as English.
  const sky = setText('#wxConditions', t(key));
  sky.removeAttribute('lang');
  // Named, so that the line follows a change of language for as long as it stands.
  sky.dataset.i18n = key;
  showNotice('');
}

export function renderWeatherError(_error, last) {
  if (last) {
    renderWeather(last, true);
    showNotice(t('weather.failedOld', { time: clockTimeAndDay(last.observedAt) }));
    return;
  }
  showNoReading('weather.failed');
  renderSource('#wxObservedAt', SOURCE(), null);
}

/** The panel as the page starts out. A city that was just chosen starts from here too. */
export function renderWeatherLoading() {
  showNoReading('weather.loading');
  const source = $('#wxObservedAt');
  source.textContent = '';
  source.classList.remove('is-old');
}
