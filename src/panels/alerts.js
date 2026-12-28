/**
 * Alerts panel — NWS CAP active alerts (gap G-08).
 *
 * v1 had no alerting. Its "severe weather" surface was a static SPC
 * Day-1 GIF and three iframes to origins that refuse to be framed. This
 * fetches real active alerts, which is the actual job of a severe-weather
 * dashboard in a region inside the eastward-shifting tornado corridor.
 *
 * It asks for the four home counties rather than one point, because a warning
 * ten miles away and moving this way matters before it covers the city.
 */

import { CONFIG } from '../core/config.js';
import { $, $$, el, emptyState, icon, renderSource, replaceChildren } from '../core/dom.js';
import { FetchError, fetchWithMeta, savedTime } from '../core/net.js';
import { clockTimeAndDay } from '../i18n/format.js';
import { getLanguage, t } from '../i18n/index.js';
import { milesToGeometry } from '../map/geo.js';
import { eventName, isTranslated } from './alert-names.js';
import { codeOf, isReal, issuedBy, isWithdrawn, officialText, sourceOf } from './alert-source.js';

/** Warnings that need action now, most dangerous first. */
const URGENT = [
  'Tornado Warning',
  'Extreme Wind Warning',
  'Severe Thunderstorm Warning',
  'Flash Flood Warning',
  'Snow Squall Warning',
  'Dust Storm Warning',
];
const SEVERITIES = ['extreme', 'severe', 'moderate', 'minor', 'unknown'];

const first = (list) => (Array.isArray(list) ? list[0] : list) ?? null;
const time = (value) => {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};

function rankOf(event, severity) {
  const urgent = URGENT.indexOf(event);
  if (urgent >= 0) return urgent;
  const kind = /Warning|Emergency/.test(event)
    ? 10
    : /Watch/.test(event)
      ? 20
      : /Advisory/.test(event)
        ? 30
        : 40;
  return kind + SEVERITIES.indexOf(severity);
}

/**
 * The weather service sends a new message each time it updates a warning. The
 * VTEC code inside stays the same, so it tells an update from a new warning.
 * "/O.CON.KTSA.TO.W.0098.000000T0000Z-261223T0545Z/" becomes "KTSA.TO.W.0098".
 */
function keyOf(parameters, id) {
  const match = /\.([A-Z]{4}\.[A-Z]{2}\.[A-Z]\.\d{4})\./.exec(codeOf(parameters) ?? '');
  return match ? match[1] : id;
}

const THREATS = ['considerable', 'destructive', 'catastrophic'];

/** What the forecaster added about this storm: confirmed or not, hail, wind. */
function readThreat(p) {
  const seen = String(first(p.tornadoDetection) ?? '').toLowerCase();
  const threat = String(
    first(p.tornadoDamageThreat) ??
      first(p.thunderstormDamageThreat) ??
      first(p.flashFloodDamageThreat) ??
      '',
  ).toLowerCase();
  const number = (value) => Number(/\d*\.?\d+/.exec(first(value) ?? '')?.[0]) || null;
  return {
    tornado:
      { observed: 'confirmed', 'radar indicated': 'radar', possible: 'possible' }[seen] ?? null,
    threat: THREATS.includes(threat) ? threat : null,
    hail: number(p.maxHailSize),
    wind: number(p.maxWindGust),
  };
}

export function readAlert(feature, city) {
  const p = feature.properties ?? {};
  const parameters = p.parameters ?? {};
  const id = p.id ?? feature.id;
  const severity = String(p.severity ?? 'unknown').toLowerCase();
  const known = SEVERITIES.includes(severity) ? severity : 'unknown';
  const event = p.event ?? 'Alert';
  const codes = p.geocode?.UGC ?? [];
  const shape = feature.geometry ?? null;
  const details = readThreat(parameters);

  // A drawn area is exact. Without one, the alert covers whole counties.
  const miles = shape
    ? milesToGeometry(city.lon, city.lat, shape)
    : codes.includes(city.county) || codes.includes(city.zone)
      ? 0
      : null;

  return {
    id,
    key: keyOf(parameters, id),
    event,
    severity: known,
    rank: rankOf(event, known),
    // Goes up when a warning gets worse, which is worth another tone.
    level: (details.tornado === 'confirmed' ? 1 : 0) + (THREATS.indexOf(details.threat) + 1) * 2,
    details,
    area: p.areaDesc ?? '',
    codes,
    ...sourceOf(p),
    onset: time(p.onset),
    end: time(p.ends) ?? time(p.expires),
    headline: p.headline ?? null,
    description: p.description ?? '',
    instruction: p.instruction ?? null,
    shape,
    feature,
    miles,
    here: miles !== null && miles <= CONFIG.CITY_RADIUS_MILES,
  };
}

/** Of two messages about one warning: the closer one, and of two equally close the one sent last. */
function comesBefore(alert, other) {
  const miles = (alert.miles ?? 999) - (other.miles ?? 999);
  return miles < 0 || (miles === 0 && (alert.sent ?? 0) > (other.sent ?? 0));
}

/** One entry per warning, however many messages about it are in the list. */
function withoutRepeats(alerts) {
  const best = new Map();
  for (const alert of alerts) {
    const other = best.get(alert.key);
    if (!other || comesBefore(alert, other)) best.set(alert.key, alert);
  }
  return [...best.values()];
}

/** The whole list. It covers the four counties, so it serves every city here. */
export async function loadAlerts(signal) {
  const { data, savedAt } = await fetchWithMeta(CONFIG.ALERTS_URL, {
    signal,
    timeout: CONFIG.ALERT_TIMEOUT_MS,
  });
  // An answer without a list must never be read as "no alerts".
  if (!Array.isArray(data?.features)) throw new FetchError('The alert list was missing');
  return { features: data.features, savedAt };
}

/** The list from the last visit, for while the weather service is slow. Null without one. */
export async function savedAlerts() {
  const response = await globalThis.caches?.match(CONFIG.ALERTS_URL);
  const features = (await response?.json())?.features;
  return Array.isArray(features) ? { features, savedAt: savedTime(response) } : null;
}

/** Sorts the list for one city and works out how far away each alert is. */
export function alertsFor(city, list) {
  // Not a drill, and not the notice that an alert has been cancelled or replaced.
  const real = list.features.filter((feature) => isReal(feature) && !isWithdrawn(feature));
  const read = stillInForce(real.map((feature) => readAlert(feature, city)));
  const alerts = withoutRepeats(read).sort(
    (a, b) => Number(b.here) - Number(a.here) || a.rank - b.rank || (a.end ?? 0) - (b.end ?? 0),
  );
  return { ...list, alerts, city };
}

export function stillInForce(alerts, now = Date.now()) {
  return alerts.filter(({ end }) => end === null || end > now);
}

/** Alerts serious enough to interrupt someone, and close enough to concern them. */
const interrupts = ({ here, severity }) =>
  here && (severity === 'extreme' || severity === 'severe');

/** Remembers what was already announced, so an update does not sound like a new warning. */
export function createWatcher() {
  const seen = new Map();
  return (alerts) => {
    const news = alerts.filter(
      (alert) => interrupts(alert) && alert.level > (seen.get(alert.key) ?? -1),
    );
    for (const alert of news) seen.set(alert.key, alert.level);
    return news;
  };
}

/* ---------- Drawing ---------- */

function until({ end, onset }) {
  if (onset !== null && onset > Date.now()) {
    if (end === null) return t('alerts.starts', { time: clockTimeAndDay(onset) });
    // The zone is named once, after the second time.
    const start = clockTimeAndDay(onset, Date.now(), { zone: false });
    return t('alerts.window', { start, end: clockTimeAndDay(end) });
  }
  return end === null ? '' : t('alerts.until', { time: clockTimeAndDay(end) });
}

function where({ here, miles }, city) {
  if (!miles) return '';
  return t(here ? 'alerts.edge' : 'alerts.away', {
    miles: miles < 10 ? miles.toFixed(1) : Math.round(miles),
    city: city.name,
  });
}

function facts({ tornado, threat, hail, wind }) {
  return [
    tornado && t(`alerts.${tornado}`),
    threat && t(`alerts.threat.${threat}`),
    hail && t('alerts.hail', { size: hail }),
    wind && t('alerts.wind', { mph: wind }),
  ].filter(Boolean);
}

/** What a screen reader says when an alert arrives. */
export function spoken(alert, city) {
  return [eventName(alert.event), until(alert), t('alerts.here', { city: city.name })]
    .filter(Boolean)
    .join('. ');
}

function card(alert, city, { open, onShowOnMap }) {
  const show = el('button', { type: 'button', class: 'text-button' }, [
    icon('geo-alt'),
    t('alerts.showOnMap'),
  ]);
  show.addEventListener('click', () => onShowOnMap(alert.id));
  const official = officialText(alert.link, { class: 'text-button' });
  const more = facts(alert.details);
  const distance = where(alert, city);

  return el(
    'article',
    { class: `alert-card alert-${alert.severity}`, dataset: { alert: alert.key } },
    [
      el('header', { class: 'alert-head' }, [
        el('h4', { class: 'alert-event', text: eventName(alert.event) }),
        el('span', { class: 'alert-severity', text: t(`severity.${alert.severity}`) }),
      ]),
      isTranslated(alert.event) &&
        el('p', { class: 'alert-official', lang: 'en', text: alert.event }),
      el('p', { class: 'alert-time', text: until(alert) }),
      more.length > 0 && el('p', { class: 'alert-facts', text: more.join(' · ') }),
      distance && el('p', { class: 'alert-area', text: distance }),
      el('p', { class: 'alert-area', lang: 'en', text: alert.area }),
      issuedBy(alert),
      el('div', { class: 'alert-actions' }, [
        // Feed text as textContent, never innerHTML. v1's pattern would have
        // executed any markup an upstream description happened to contain.
        el('details', { class: 'alert-detail', open }, [
          el('summary', { text: t('alerts.fullText') }),
          el('p', { lang: 'en', text: alert.description.trim() }),
          alert.instruction &&
            el('p', { class: 'alert-instruction', lang: 'en', text: alert.instruction.trim() }),
        ]),
        show,
        official,
      ]),
    ],
  );
}

let drawn = '';

export function renderAlerts({ alerts, city, savedAt, loadedAt }, { onShowOnMap }) {
  const here = alerts.filter((alert) => alert.here);
  const badge = $('#alertCount');
  badge.textContent = String(alerts.length);
  badge.hidden = alerts.length === 0;
  // "No alerts" is only worth something with the time it was true.
  renderSource('#alertsSource', t('source.nws'), loadedAt ?? savedAt, Boolean(savedAt));

  // The list is checked every minute. Leaving it alone when nothing changed
  // keeps the reader's place and any alert they have opened.
  const signature = JSON.stringify([
    getLanguage(),
    city.id,
    savedAt,
    alerts.map(({ id, miles, onset }) => [id, miles, onset !== null && onset > Date.now()]),
  ]);
  if (signature === drawn) return;
  const open = new Set(
    $$('#alertList details[open]').map((node) => node.closest('[data-alert]').dataset.alert),
  );
  drawn = signature;

  // An old empty list must never look like an all-clear.
  if (!alerts.length) {
    replaceChildren(
      '#alertList',
      savedAt
        ? emptyState(
            'exclamation-triangle',
            t('alerts.failedNone', { time: clockTimeAndDay(savedAt) }),
            true,
          )
        : emptyState('shield-check', t('alerts.none')),
    );
    return;
  }
  const cards = (list) =>
    list.map((alert) => card(alert, city, { open: open.has(alert.key), onShowOnMap }));
  const elsewhere = alerts.filter((alert) => !alert.here);
  replaceChildren(
    '#alertList',
    ...(savedAt
      ? [
          el('p', {
            class: 'panel-problem',
            text: t('alerts.failedOld', { time: clockTimeAndDay(savedAt) }),
          }),
        ]
      : []),
    el('h3', { class: 'alert-group', text: t('alerts.here', { city: city.name }) }),
    ...(here.length
      ? cards(here)
      : [el('p', { class: 'panel-notice', text: t('alerts.noneHere', { city: city.name }) })]),
    ...(elsewhere.length
      ? [el('h3', { class: 'alert-group', text: t('alerts.nearby') }), ...cards(elsewhere)]
      : []),
  );
}

/** An old list stays up, marked as old, without the alerts that have since run out. */
export function renderAlertsError(_error, last, options) {
  if (!last) {
    drawn = '';
    $('#alertCount').hidden = true;
    renderSource('#alertsSource', t('source.nws'), null);
    replaceChildren('#alertList', emptyState('exclamation-triangle', t('alerts.failed'), true));
    return;
  }
  renderAlerts({ ...last, alerts: stillInForce(last.alerts), savedAt: last.loadedAt }, options);
}

/** Opens one alert in the list. Returns false when the list does not have it. */
export function openAlert(id, alerts) {
  const key = alerts.find((alert) => alert.id === id)?.key;
  const node = $$('#alertList [data-alert]').find(({ dataset }) => dataset.alert === key);
  if (!node) return false;
  const details = $('details', node);
  details.open = true;
  node.scrollIntoView({ block: 'nearest' });
  $('summary', details).focus({ preventScroll: true });
  return true;
}
