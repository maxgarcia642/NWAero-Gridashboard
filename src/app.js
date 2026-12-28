/**
 * NWAero Grid Dashboard — application entry point.
 *
 * Replaces v1's weather.js, which mixed configuration, state, DOM strings,
 * fetch logic, four independent setInterval timers, a decorative countdown
 * that never triggered anything, and a runtime-injected <style> block in
 * one 670-line file with no module boundaries and no tests.
 */

import { audioReady, playAlert, unlockAudio } from './core/audio.js';
import { CITIES, CONFIG, cityById } from './core/config.js';
import { $, el, renderStatus, setIcon, setText } from './core/dom.js';
import { Scheduler } from './core/net.js';
import { mmss, readJSON, writeJSON } from './core/util.js';
import { ago, clockWithSeconds } from './i18n/format.js';
import { detectLanguage, setLanguage, t } from './i18n/index.js';
import { loadAir, renderAir, renderAirError, renderAirLoading } from './panels/air.js';
import { eventName } from './panels/alert-names.js';
import {
  alertsFor,
  createWatcher,
  loadAlerts,
  openAlert,
  renderAlerts,
  renderAlertsError,
  savedAlerts,
  spoken,
  stillInForce,
} from './panels/alerts.js';
import { loadGrid, renderGrid, renderGridError } from './panels/grid.js';
import { mountMap } from './panels/map.js';
import {
  forecastPage,
  loadWeather,
  renderWeather,
  renderWeatherError,
  renderWeatherLoading,
} from './panels/weather.js';

/** The longest the map waits for alerts and weather to go first. */
const MAP_WAIT = 3000;

const app = {
  city: cityById(readJSON(CONFIG.STORAGE_KEYS.city, CONFIG.DEFAULT_CITY)),
  soundEnabled: readJSON(CONFIG.STORAGE_KEYS.sound, false) === true,
  scheduler: new Scheduler(),
  map: null,
};

/* ---------------------------------------------------------------- *
 * Feeds. Each one loads, then draws. The last good data is kept so a
 * failure or a change of language never blanks a panel.
 * ---------------------------------------------------------------- */

const alertOptions = { onShowOnMap: (id) => app.map?.focusAlert(id) };
const findNews = createWatcher();

const FEEDS = {
  alerts: {
    panel: 'alertsPanel',
    // The one feed that must keep going while the tab is in the background.
    background: true,
    // Someone may switch city while the answer is on its way, so the city comes last.
    load: async (signal) => {
      const list = await loadAlerts(signal);
      return alertsFor(app.city, list);
    },
    saved: async () => {
      const list = await savedAlerts();
      return list && alertsFor(app.city, list);
    },
    render: (data) => renderAlerts(data, alertOptions),
    fail: (error, last) => {
      renderAlertsError(error, last, alertOptions);
      // A warning can end while the weather service cannot be reached. The list
      // then drops it, and the tab and the red line must not go on showing it.
      reportSeverity(alertsNow());
    },
    after: ({ alerts }) => reportAlerts(alerts),
  },
  weather: {
    panel: 'weatherPanel',
    load: (signal) => loadWeather(app.city, signal),
    render: renderWeather,
    fail: renderWeatherError,
  },
  air: {
    panel: 'airPanel',
    load: (signal) => loadAir(app.city, signal),
    render: renderAir,
    fail: renderAirError,
  },
  grid: { panel: 'gridPanel', load: loadGrid, render: renderGrid, fail: renderGridError },
};

/** Keeps new data and draws it. */
function update(feed, data) {
  feed.data = { ...data, loadedAt: data.savedAt ?? Date.now() };
  feed.render(feed.data);
  feed.after?.(feed.data);
}

/** Draws what a feed has, marked as old when the last try to update it failed. */
function draw(feed) {
  if (feed.error) feed.fail(feed.error, feed.data);
  else if (feed.data) feed.render(feed.data);
}

/** Says that the source is slow, and fills an empty panel with what was saved last time. */
async function bridgeWait(feed, stamp) {
  stamp.textContent = t('status.slow');
  if (feed.data || !feed.saved) return;
  const saved = await feed.saved().catch(() => null);
  // The answer itself may have come in the meantime.
  if (saved && !feed.data) update(feed, saved);
}

function showState(feed, state, detail) {
  const panel = document.getElementById(feed.panel);
  const stamp = $('.panel-stamp', panel);
  // A panel that still needs its key has nothing to show, live or old.
  const answered = state === 'ok' || state === 'stale';
  const shown =
    answered && feed.data?.unconfigured
      ? 'off'
      : // A model's figure is fresh, but it is not a reading, and "Live" would say it is.
        state === 'ok' && feed.data?.kind === 'model'
        ? 'estimate'
        : state;
  const more = renderStatus($('.feed-status', panel), shown, detail);
  clearTimeout(feed.slow);
  if (state === 'loading') {
    feed.slow = setTimeout(bridgeWait, CONFIG.SLOW_AFTER_MS, feed, stamp);
    return;
  }
  feed.answered?.();
  feed.error = state === 'error' ? detail.error : null;
  if (feed.error) draw(feed);
  const age = feed.error && feed.data && t('status.lastGood', { age: ago(feed.data.loadedAt) });
  stamp.textContent = [more, age].filter(Boolean).join(' ');
}

function registerFeeds() {
  for (const [name, feed] of Object.entries(FEEDS)) {
    app.scheduler.register(name, {
      interval: CONFIG.REFRESH[name],
      background: feed.background,
      onState: (state, detail) => showState(feed, state, detail),
      run: async (signal) => {
        const data = await feed.load(signal);
        signal.throwIfAborted();
        update(feed, data);
        return data;
      },
    });
  }
}

/** Settles when each of these feeds has answered once, or when the time is up. */
function firstAnswers(names, limit) {
  const answer = (name) =>
    new Promise((resolve) => {
      FEEDS[name].answered = resolve;
    });
  return Promise.race([
    Promise.all(names.map(answer)),
    new Promise((resolve) => setTimeout(resolve, limit)),
  ]);
}

/** Draws every panel again from what it already has, for a new language. */
function redraw() {
  for (const [name, feed] of Object.entries(FEEDS)) {
    draw(feed);
    // What it said about the last try is in the old language.
    $('.panel-stamp', document.getElementById(feed.panel)).textContent = '';
    const { state, detail } = app.scheduler.status(name);
    showState(feed, state, detail);
  }
  showSound();
  reportTitle();
}

/* ---------------------------------------------------------------- *
 * Warnings: tone, tab title, screen reader, map
 * ---------------------------------------------------------------- */

const alertsNow = () => stillInForce(FEEDS.alerts.data?.alerts ?? []);

/** The most urgent warning covering the city also shows in the browser tab. */
function reportTitle() {
  const top = alertsNow().find(({ here, rank }) => here && rank < 20);
  document.title = top
    ? `⚠ ${eventName(top.event)}: ${app.city.name}`
    : `${t('app.title')} — ${t('app.tagline')}`;
}

/** Marks the page while a severe warning covers the city, and names the worst one in the tab. */
function reportSeverity(alerts) {
  document.body.classList.toggle(
    'has-severe',
    alerts.some(({ here, severity }) => here && (severity === 'extreme' || severity === 'severe')),
  );
  reportTitle();
}

function reportAlerts(alerts) {
  const news = findNews(alerts);
  if (news.length) {
    setText('#alertAnnouncer', news.map((alert) => spoken(alert, app.city)).join('. '));
    if (app.soundEnabled) playAlert({ urgent: news.some(({ rank }) => rank < 2) });
  }
  reportSeverity(alerts);
  app.map?.setAlerts(alerts);
}

/* ---------------------------------------------------------------- *
 * Controls
 * ---------------------------------------------------------------- */

function showSound() {
  const button = $('#soundToggle');
  const blocked = app.soundEnabled && !audioReady();
  button.setAttribute('aria-pressed', String(app.soundEnabled));
  button.classList.toggle('is-blocked', blocked);
  button.title = blocked
    ? t('sound.blocked')
    : t(app.soundEnabled ? 'sound.on' : 'sound.off', { city: app.city.name });
  setIcon(button, app.soundEnabled ? 'volume-up-fill' : 'volume-mute-fill');
}

/**
 * Browsers stay silent until the first click or key press on a page. A visitor
 * who left the sound on last time gets it back with whatever they click first.
 */
function unlockOnFirstTouch() {
  if (!app.soundEnabled || audioReady()) return;
  const unlock = async () => {
    if (app.soundEnabled && (await unlockAudio())) {
      for (const type of ['pointerup', 'keydown']) removeEventListener(type, unlock);
    }
    showSound();
  };
  for (const type of ['pointerup', 'keydown']) addEventListener(type, unlock);
}

/** Points the forecast link at the chosen city. */
function showForecast() {
  $('#wxForecast').href = forecastPage(app.city);
}

function changeCity(id) {
  app.city = cityById(id);
  writeJSON(CONFIG.STORAGE_KEYS.city, app.city.id);
  showForecast();
  const { alerts } = FEEDS;
  if (alerts.data) {
    alerts.data = alertsFor(app.city, alerts.data);
    draw(alerts);
    alerts.after(alerts.data);
  }
  // Another city's numbers must not stay up while the new ones load, or if they fail to.
  renderWeatherLoading();
  renderAirLoading();
  for (const name of ['weather', 'air']) {
    FEEDS[name].data = null;
    // Nor does its failure say anything about this one.
    FEEDS[name].error = null;
    app.scheduler.refresh(name);
  }
  app.map?.setCity(app.city);
  showSound();
}

function changeLanguage(language) {
  setLanguage(language);
  redraw();
  app.map?.setLanguage();
}

function bindControls() {
  const refresh = $('#refreshAll');
  refresh.addEventListener('click', () => {
    app.scheduler.refresh();
    app.map?.refresh();
    refresh.classList.add('is-spinning');
    setTimeout(() => refresh.classList.remove('is-spinning'), 900);
  });

  const citySelect = $('#citySelect');
  citySelect.replaceChildren(
    ...CITIES.map(({ id, name }) =>
      el('option', { value: id, selected: id === app.city.id }, [name]),
    ),
  );
  citySelect.addEventListener('change', () => changeCity(citySelect.value));

  const langSelect = $('#langSelect');
  langSelect.value = document.documentElement.lang;
  langSelect.addEventListener('change', () => changeLanguage(langSelect.value));

  $('#soundToggle').addEventListener('click', async () => {
    app.soundEnabled = !app.soundEnabled;
    writeJSON(CONFIG.STORAGE_KEYS.sound, app.soundEnabled);
    // Autoplay policy requires a user gesture; this click is that gesture.
    if (app.soundEnabled && (await unlockAudio())) playAlert({ volume: 0.12 });
    showSound();
  });

  addEventListener('online', () => {
    app.scheduler.retryFailed();
    app.map?.refresh();
  });
}

/* ---------------------------------------------------------------- *
 * Clock and countdown. The countdown is derived from the scheduler
 * rather than kept in a parallel variable, so it cannot drift out of
 * sync with the real refresh the way v1's did.
 * ---------------------------------------------------------------- */

function startClock() {
  const tick = () => {
    $('#clock').textContent = clockWithSeconds(Date.now());
    const seconds = app.scheduler.secondsUntil('weather');
    $('#nextRefresh').textContent = seconds === null ? '—' : mmss(seconds);
  };
  tick();
  setInterval(tick, 1000);
}

function boot() {
  setLanguage(detectLanguage());
  bindControls();
  showSound();
  showForecast();
  unlockOnFirstTouch();
  registerFeeds();
  app.map = mountMap({
    getCity: () => app.city,
    onAlert: (id) => openAlert(id, alertsNow()),
    ready: firstAnswers(['alerts', 'weather'], MAP_WAIT),
  });
  app.scheduler.start().bindVisibility();
  startClock();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Offline support is an enhancement; failing to register is not fatal.
    });
  }
}

// Module scripts run after the page is parsed, so everything is in place.
boot();
