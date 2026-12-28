/**
 * Grid panel — SPP demand from EIA-930. Closes gap G-03.
 *
 * The product has been called NWA GRID since v1 while containing no grid
 * data of any kind. This panel is what makes the name true.
 */

import { CONFIG } from '../core/config.js';
import { $, el, emptyState, outsideLink, replaceChildren } from '../core/dom.js';
import { fetchWithMeta } from '../core/net.js';
import { fmt } from '../core/util.js';
import { clockTimeAndDay, weekdayHour, weekdayHourZone } from '../i18n/format.js';
import { t } from '../i18n/index.js';
import { demandChart } from './grid-chart.js';

/** Figures are published an hour or two behind. Much later means the source has stalled. */
const MAX_AGE = 6 * 60 * 60 * 1000;

export async function loadGrid(signal) {
  let answer;
  try {
    answer = await fetchWithMeta(CONFIG.PROXY_GRID, { signal });
  } catch (error) {
    // A missing key is the maintainer's to fix. The panel says so, and does not
    // call it an outage or keep trying every few seconds.
    if (error?.code === 'unconfigured') return { unconfigured: true, series: [], savedAt: null };
    throw error;
  }
  const { data, savedAt } = answer;
  // Older versions of the function said the same thing with a calm 200, and a
  // saved copy of such an answer may still come back.
  if (data?.error === 'unconfigured') return { unconfigured: true, series: [], savedAt: null };
  const series = (data?.series ?? [])
    .map(({ time, megawatts }) => ({ time: Date.parse(time), gigawatts: megawatts / 1000 }))
    .filter(({ time, gigawatts }) => Number.isFinite(time) && Number.isFinite(gigawatts))
    .sort((a, b) => a.time - b.time);
  const latest = series.at(-1) ?? null;
  return {
    unconfigured: false,
    series,
    latest,
    peak: series.reduce(
      (max, point) => (max && max.gigawatts >= point.gigawatts ? max : point),
      null,
    ),
    stale: latest !== null && Date.now() - latest.time > MAX_AGE,
    savedAt,
  };
}

const gridMonitor = () =>
  outsideLink(
    'https://www.eia.gov/electricity/gridmonitor/dashboard/electric_overview/balancing_authority/SWPP',
    t('grid.official'),
    { class: 'action-link', arrow: true },
  );

/** The agency asks to be named as the source in these words. */
const footnote = () =>
  el('p', { class: 'panel-footnote' }, [
    `${t('source.label')}: ${t('source.eia')}. `,
    t('grid.context'),
  ]);

function table(series) {
  return el('details', { class: 'grid-table' }, [
    el('summary', { text: t('grid.table') }),
    el('div', { class: 'table-scroll', tabindex: '0' }, [
      el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { scope: 'col', text: t('grid.hour') }),
            el('th', { scope: 'col', text: t('grid.demand') }),
          ]),
        ]),
        el(
          'tbody',
          {},
          [...series]
            .reverse()
            .map(({ time, gigawatts }) =>
              el('tr', {}, [
                el('td', { text: weekdayHour(time) }),
                el('td', { text: fmt(gigawatts, 1) }),
              ]),
            ),
        ),
      ]),
    ]),
  ]);
}

export function renderGrid({ unconfigured, series, latest, peak, stale }, failed = false) {
  if (unconfigured) {
    replaceChildren(
      '#gridBody',
      el('p', { class: 'panel-notice', text: t('grid.setup') }),
      gridMonitor(),
      footnote(),
    );
    return;
  }
  if (!series.length) {
    replaceChildren('#gridBody', emptyState('info-circle', t('grid.empty')), gridMonitor());
    return;
  }
  const open = $('#gridBody .grid-table')?.open;
  const rows = table(series);
  if (open) rows.open = true;
  replaceChildren(
    '#gridBody',
    el('p', { class: 'grid-load' }, [
      fmt(latest.gigawatts, 1),
      el('span', { class: 'grid-unit', text: ' GW' }),
    ]),
    el('p', {
      class: `grid-latest${failed || stale ? ' is-old' : ''}`,
      text: t('grid.latest', { time: clockTimeAndDay(latest.time) }),
    }),
    demandChart(series),
    el('p', {
      class: 'grid-peak',
      text: t('grid.peak', { value: fmt(peak.gigawatts, 1), time: weekdayHourZone(peak.time) }),
    }),
    rows,
    footnote(),
  );
}

export function renderGridError(_error, last) {
  if (!last || last.unconfigured || !last.latest) {
    replaceChildren(
      '#gridBody',
      emptyState('exclamation-triangle', t('grid.failed'), true),
      gridMonitor(),
    );
    return;
  }
  renderGrid(last, true);
  $('#gridBody').prepend(
    el('p', {
      class: 'panel-problem',
      text: t('grid.failedOld', { time: clockTimeAndDay(last.latest.time) }),
    }),
  );
}
