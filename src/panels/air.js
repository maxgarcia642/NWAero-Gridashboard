/**
 * Air-quality panel — closes gap G-02, which v1 did not address at all.
 *
 * Real monitors come first. Where none has a recent reading, a computer model
 * fills in, and the panel says that it is an estimate.
 */

import { CONFIG } from '../core/config.js';
import { el, emptyState, icon, outsideLink, replaceChildren, sourceText } from '../core/dom.js';
import { FetchError, fetchWithMeta } from '../core/net.js';
import { aqiBand, fmt, pm25ToAQI } from '../core/util.js';
import { ago, clockTimeAndDay } from '../i18n/format.js';
import { t } from '../i18n/index.js';

const MAX_AGE = 3 * 60 * 60 * 1000;

async function loadMonitors(city, signal) {
  const url = `${CONFIG.PROXY_AIR}?lat=${city.lat}&lon=${city.lon}`;
  const { data, savedAt } = await fetchWithMeta(url, { signal });
  const stations = (data?.measurements ?? [])
    .map((m) => ({
      name: m.location,
      provider: m.provider ?? null,
      pm25: m.value,
      aqi: pm25ToAQI(m.value),
      miles: m.miles ?? null,
      observedAt: Date.parse(m.observedAt ?? '') || null,
    }))
    .filter(({ aqi, observedAt }) => aqi && observedAt && Date.now() - observedAt < MAX_AGE)
    .sort((a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9));
  if (!stations.length) return null;
  return {
    kind: 'measured',
    aqi: stations[0].aqi,
    time: stations[0].observedAt,
    stations,
    savedAt,
  };
}

async function loadModel(city, signal) {
  const query = new URLSearchParams({
    latitude: city.lat,
    longitude: city.lon,
    current: 'us_aqi,pm2_5,ozone',
    timeformat: 'unixtime',
  });
  const { data, savedAt } = await fetchWithMeta(`${CONFIG.AIR_MODEL}?${query}`, { signal });
  const now = data?.current;
  if (typeof now?.us_aqi !== 'number') throw new FetchError('The model sent no index');
  return {
    kind: 'model',
    aqi: { aqi: Math.round(now.us_aqi), key: aqiBand(now.us_aqi), beyondScale: now.us_aqi > 500 },
    pm25: now.pm2_5 ?? null,
    ozone: now.ozone ?? null,
    time: now.time * 1000,
    savedAt,
  };
}

export async function loadAir(city, signal) {
  let noMonitors = false;
  const measured = await loadMonitors(city, signal).catch((error) => {
    // A missing key is the maintainer's to fix, and the panel says that it is missing.
    noMonitors = error?.code === 'unconfigured';
    return null;
  });
  signal?.throwIfAborted();
  return { ...(measured ?? (await loadModel(city, signal))), noMonitors, city };
}

const row = (name, value, meta) =>
  el('li', { class: 'air-row' }, [
    el('span', { class: 'air-name', text: name }),
    el('span', { class: 'air-value', text: value }),
    meta && el('span', { class: 'air-meta', text: meta }),
  ]);

const micrograms = (value) => `${fmt(value, 1)} µg/m³`;

/** OpenAQ collects readings from others, and the terms ask for both names. */
function credit(stations) {
  const providers = [...new Set(stations.map(({ provider }) => provider).filter(Boolean))];
  return [
    `${t('source.label')}: `,
    outsideLink('https://openaq.org/', 'OpenAQ'),
    providers.length > 0 && ` (${providers.join(', ')})`,
    '. ',
  ];
}

export function renderAir(result, failed = false) {
  const { aqi, kind, city, stations, time } = result;
  const band = aqi.beyondScale ? t('air.beyond') : t(`air.band.${aqi.key}`);
  const source =
    kind === 'model'
      ? t('air.model', { city: city.name })
      : t('air.measured', { name: stations[0].name ?? t('air.unnamed') });

  const shown = kind === 'model' ? [] : stations.slice(0, 5);
  const rows =
    kind === 'model'
      ? [
          row(t('air.pm25'), micrograms(result.pm25)),
          result.ozone !== null && row(t('air.ozone'), micrograms(result.ozone)),
        ]
      : shown.map((s) =>
          row(
            s.name ?? t('air.unnamed'),
            micrograms(s.pm25),
            [s.miles !== null && `${fmt(s.miles, 1)} mi`, ago(s.observedAt)]
              .filter(Boolean)
              .join(' · '),
          ),
        );

  replaceChildren(
    '#airBody',
    el('div', { class: `aqi-gauge aqi-${aqi.key}` }, [
      el('p', { class: 'aqi-value' }, [
        el('span', { class: 'visually-hidden', text: t('air.gauge', { aqi: aqi.aqi, band }) }),
        el('span', { 'aria-hidden': 'true', text: String(aqi.aqi) }),
      ]),
      el('p', { class: 'aqi-label', 'aria-hidden': 'true', text: band }),
    ]),
    el('p', { class: `air-source${failed ? ' is-old' : ''}` }, [
      kind === 'model' ? icon('info-circle') : icon('geo-alt'),
      el('span', { text: sourceText(source, time) }),
    ]),
    el('ul', { class: 'air-list' }, rows),
    el('p', { class: 'panel-footnote' }, [
      ...(kind === 'model'
        ? [
            outsideLink('https://open-meteo.com/', t('footer.weatherLicence')),
            ' (',
            outsideLink('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'),
            '). ',
            t('air.footModel'),
            result.noMonitors && ` ${t('air.noMonitors')}`,
          ]
        : [...credit(shown), t('air.footMeasured')]),
      ' ',
      outsideLink(
        `https://www.airnow.gov/?city=${encodeURIComponent(city.name)}&state=AR&country=USA`,
        t('air.official'),
        { arrow: true },
      ),
      '.',
    ]),
  );
}

/** The panel as the page starts out. A city that was just chosen starts from here too. */
export function renderAirLoading() {
  replaceChildren(
    '#airBody',
    el('p', { class: 'panel-notice', dataset: { i18n: 'air.loading' }, text: t('air.loading') }),
  );
}

export function renderAirError(_error, last) {
  if (!last) {
    replaceChildren('#airBody', emptyState('exclamation-triangle', t('air.failed'), true));
    return;
  }
  renderAir(last, true);
  document.getElementById('airBody').prepend(
    el('p', {
      class: 'panel-problem',
      text: t('air.failedOld', { time: clockTimeAndDay(last.time) }),
    }),
  );
}
