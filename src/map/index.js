/**
 * The satellite and radar panel. This file and everything it imports load only
 * when the panel comes near the screen, so the rest of the dashboard stays light.
 */

import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './map.css';

import { $, el, icon } from '../core/dom.js';
import { waitFor } from '../core/net.js';
import { ago, calendarDay, clockTime, clockTimeBare, compass, detail } from '../i18n/format.js';
import { getLanguage, t } from '../i18n/index.js';
import { eventName } from '../panels/alert-names.js';
import { issuedBy, officialText } from '../panels/alert-source.js';
import { REGION } from './clouds.js';
import { createSwipe, linkMaps } from './compare.js';
import counties from './data/counties.json';
import tornadoes from './data/tornadoes-2024.json';
import { watchGaps } from './gaps.js';
import { boundsOf } from './geo.js';
import { createLive, LATE_RADAR, radarLayer } from './live.js';
import { describePlace, readPosition } from './place.js';
import { RADAR_PROTOCOL, RADAR_SCALE, radarTile } from './radar.js';
import {
  AERIAL_YEARS,
  aerialScene,
  canReadFiles,
  createSceneLayers,
  passScene,
  registerSceneTiles,
  sceneInfo,
  sceneMinZoom,
} from './scenes.js';
import { bestPass, passOn, recentPasses } from './sentinel.js';
import { buildStyle, IMAGERY_TOP, isNameLayer, isWarningLayer } from './style.js';
import {
  countyShapes,
  loadRegionWarnings,
  motionShapes,
  summarize,
  warningShapes,
} from './warnings.js';

const MODES = ['live', 'photos', 'compare'];
const VIEWS = {
  region: { center: [-94.35, 36.15], zoom: 6.7 },
  home: { center: [-94.13, 36.17], zoom: 8.9 },
};
const PHOTO_ZOOM = 15;

/** Views worth opening first. Each was picked by looking at both pictures. */
const PRESETS = [
  {
    id: 'decatur',
    center: [-94.552, 36.333],
    zoom: 13.9,
    from: 'aerial-2023',
    to: 'aerial-2025',
    tracks: true,
  },
  {
    id: 'space',
    center: [-94.54, 36.335],
    zoom: 11.4,
    from: 'day-2024-05-10',
    to: 'day-2024-06-14',
    tracks: true,
  },
  { id: 'pinnacle', center: [-94.181, 36.298], zoom: 14.1, from: 'aerial-2010', to: 'aerial-2025' },
  {
    id: 'bentonville',
    center: [-94.2035, 36.366],
    zoom: 15,
    from: 'aerial-2010',
    to: 'aerial-2025',
  },
];

const CREDITS = [
  'USGS The National Map',
  'USDA Farm Production and Conservation - Business Center, Geospatial Enterprise Operations',
  // The satellite pictures here date from 2024 to today.
  `Contains modified Copernicus Sentinel data 2024–${new Date().getUTCFullYear()}`,
  'NOAA NESDIS, CIRA',
  'NASA EOSDIS GIBS',
  'NOAA NWS, Iowa Environmental Mesonet',
];

const REFRESH_LIVE = 150_000;
const REFRESH_WARNINGS = 60_000;

const collection = (features) => ({ type: 'FeatureCollection', features });

function mapLocale() {
  return {
    'AttributionControl.ToggleAttribution': t('map.ui.credits'),
    'FullscreenControl.Enter': t('map.ui.fullscreen'),
    'FullscreenControl.Exit': t('map.ui.exitFullscreen'),
    'GeolocateControl.FindMyLocation': t('map.ui.locate'),
    'GeolocateControl.LocationNotAvailable': t('map.ui.noLocation'),
    'Map.Title': t('map.ui.title'),
    'NavigationControl.ResetBearing': t('map.ui.north'),
    'NavigationControl.ZoomIn': t('map.ui.zoomIn'),
    'NavigationControl.ZoomOut': t('map.ui.zoomOut'),
    'Popup.Close': t('map.ui.close'),
    'CooperativeGesturesHandler.WindowsHelpText': t('map.ui.scrollWindows'),
    'CooperativeGesturesHandler.MacHelpText': t('map.ui.scrollMac'),
    'CooperativeGesturesHandler.MobileHelpText': t('map.ui.scrollTouch'),
  };
}

function createMap(container, options) {
  return new maplibregl.Map({
    container,
    style: buildStyle({ lang: getLanguage(), counties }),
    minZoom: 5,
    maxZoom: 19.4,
    maxBounds: [REGION.slice(0, 2), REGION.slice(2)],
    attributionControl: false,
    pixelRatio: Math.min(globalThis.devicePixelRatio || 1, 2),
    refreshExpiredTiles: false,
    fadeDuration: 150,
    locale: mapLocale(),
    ...options,
  });
}

const styleReady = (map) => new Promise((resolve) => map.once('style.load', resolve));

const warningLabel = (event, end) =>
  end === null
    ? eventName(event)
    : t('map.until', { event: eventName(event), time: clockTime(end) });

const motionLabel = ({ heading, mph }) =>
  t('map.motion', { direction: compass(heading), mph: Math.round(mph) });

/**
 * @param {{ city: object, onAlert: (id: string) => boolean }} options
 *   onAlert opens an alert in the list and says whether the list has it
 */
export async function createMapPanel({ city, onAlert }) {
  registerSceneTiles();
  maplibregl.addProtocol(RADAR_PROTOCOL, radarTile);
  maplibregl.setWorkerUrl(workerUrl);

  const stage = $('#mapStage');
  const nodes = {
    modes: $('#mapModes'),
    controls: $('#mapControls'),
    summary: $('#mapSummary'),
    list: $('#mapList'),
  };
  const state = {
    city,
    mode: 'live',
    scene: aerialScene(AERIAL_YEARS[0]),
    newest: null,
    preset: PRESETS[0],
    from: PRESETS[0].from,
    to: PRESETS[0].to,
    layers: { radar: true, clouds: true, warnings: true, names: true },
    cameras: { live: VIEWS.region },
    alerts: [],
    region: [],
    warningsAt: null,
    warningsAsked: null,
    warningsFailed: false,
    // How often in a row each source has failed, which sets the wait before the next try.
    warningFailures: 0,
    liveFailures: 0,
    radarIncomplete: false,
    // Where the reader is, once they ask. Kept here in memory and nowhere else.
    place: null,
  };
  let ui = null;

  /* ---------------- building and tearing down the map ---------------- */

  async function build() {
    // A new map has no dot for the reader's position, so it says nothing about it either.
    Object.assign(state, { step: null, liveLoading: true, liveFailed: false, place: null });
    const lower = el('div', { class: 'map-canvas' });
    const overlay = el('div', { class: 'map-overlay maplibregl-map' });
    const chip = el('p', { class: 'map-chip' });
    const chipTo = el('p', { class: 'map-chip map-chip-to', hidden: true });
    const legend = buildLegend();
    const busy = el('div', { class: 'map-busy', hidden: true });
    stage.replaceChildren(lower, overlay, busy);
    overlay.append(chip, chipTo, legend);

    const camera = state.cameras[state.mode] ?? VIEWS.region;
    const map = createMap(lower, { ...camera, cooperativeGestures: true });
    const work = new AbortController();
    const gaps = watchGaps(
      map,
      () => {
        setBusy(false);
        describe();
      },
      (id) => switchedOn(id) ?? ui?.live?.wants(id) ?? ui?.scenes?.wants(id) ?? true,
    );
    ui = {
      map,
      gaps,
      lower,
      overlay,
      chip,
      chipTo,
      legend,
      busy,
      work,
      live: null,
      scenes: null,
      upper: null,
    };

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(
      new maplibregl.FullscreenControl({ container: stage.closest('section') }),
      'top-right',
    );
    // The browser is asked for a position only when this button is pressed.
    const locate = new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: PHOTO_ZOOM } });
    const setPlace = (place) => {
      state.place = place;
      describeWarnings();
    };
    locate.on('geolocate', (position) => setPlace(readPosition(position)));
    locate.on('outofmaxbounds', () => setPlace({ beyond: true, at: Date.now() }));
    locate.on('error', () => setPlace(null));
    map.addControl(locate, 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');
    map.addControl(
      new maplibregl.AttributionControl({ compact: true, customAttribution: CREDITS }),
      'bottom-right',
    );
    // Credits are open at first, as OpenStreetMap asks, and then make room for the map.
    const credits = $('.maplibregl-ctrl-attrib', lower);
    const fold = setTimeout(() => credits?.classList.remove('maplibregl-compact-show'), 5000);
    work.signal.addEventListener('abort', () => clearTimeout(fold), { once: true });
    // The controls move above the second map, which covers the first when comparing.
    overlay.append($('.maplibregl-control-container', lower));

    map.on('dataloading', () => setBusy(true));
    map.on('moveend', describe);

    await styleReady(map);
    if (work.signal.aborted) return;
    ui.scenes = createSceneLayers(map, IMAGERY_TOP);
    // A map that has been replaced can still have answers on their way. They
    // belong to nobody, and must not be written over those of the new map.
    const mine =
      (report) =>
      (...values) => {
        if (ui?.map === map) report(...values);
      };
    ui.live = createLive(map, IMAGERY_TOP, {
      shown: state.layers,
      onStep: mine((step) => {
        state.step = step;
        describe();
        syncTimeline();
      }),
      onPlaying: mine(syncPlayButton),
      onProgress: mine((done, total) => syncPlayButton(ui.live.player.playing, done, total)),
    });
    map.getSource('city').setData(cityPoint());
    bindWarningClicks(map);
    // Warnings come first. Nothing below waits for a picture to arrive.
    startClocks(work.signal);
    await enter(state.mode, { first: true });
  }

  function destroy() {
    if (!ui) return;
    leaveCompare();
    ui.work.abort();
    ui.live?.end();
    ui.map.remove();
    ui = null;
    stage.replaceChildren();
  }

  function setBusy(on) {
    if (ui) ui.busy.hidden = !on;
  }

  function cityPoint() {
    return {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [state.city.lon, state.city.lat] },
    };
  }

  /* ---------------- the three modes ---------------- */

  function rememberCamera() {
    const { map } = ui;
    state.cameras[state.mode] = { center: map.getCenter().toArray(), zoom: map.getZoom() };
  }

  async function setMode(mode) {
    if (mode === state.mode || !ui?.live) return;
    rememberCamera();
    if (state.mode === 'compare') leaveCompare();
    if (state.mode === 'live') ui.live.stop();
    state.mode = mode;
    await enter(mode);
  }

  async function enter(mode, { first = false } = {}) {
    const { map, live, scenes, legend } = ui;
    showLayers();
    legend.hidden = mode !== 'live' || !state.layers.radar;
    renderModes();
    renderControls();

    const camera =
      state.cameras[mode] ??
      (mode === 'photos'
        ? { center: [state.city.lon, state.city.lat], zoom: PHOTO_ZOOM }
        : state.preset);
    if (!first) map.jumpTo({ center: camera.center, zoom: camera.zoom, bearing: 0, pitch: 0 });

    if (mode === 'live') {
      scenes.hide();
      live.start();
      refreshLive();
    } else if (mode === 'photos') {
      scenes.show(state.scene).then(describe);
      findNewestPass();
    } else {
      await enterCompare();
    }
    describe();
  }

  /** Whether the reader's switches leave a layer of names or warnings on. Null for any other layer. */
  const switchedOn = (id) =>
    isNameLayer(id)
      ? state.layers.names
      : isWarningLayer(id)
        ? state.mode === 'live' && state.layers.warnings
        : null;

  function showLayers() {
    for (const map of [ui.map, ui.upper?.map].filter(Boolean)) {
      for (const { id } of map.getStyle().layers) {
        const on = switchedOn(id);
        if (on !== null) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      }
    }
  }

  /* ---------------- live weather ---------------- */

  async function refreshLive() {
    if (state.mode !== 'live' || !ui?.live) return;
    const { live } = ui;
    // Counted from the start, so a slow load is not called off by the next one.
    state.liveAt = Date.now();
    state.liveLoading = true;
    state.liveFailed = false;
    let failed = true;
    let incomplete = false;
    try {
      const news = await live.refresh();
      // Clouds alone are not enough: without the radar nobody can see whether it rains.
      failed = !news.radar;
      incomplete = news.incomplete;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
    // The map may have been built again meanwhile, for example in another language.
    if (ui?.live !== live) return;
    state.liveFailed = failed;
    state.liveFailures = failed ? state.liveFailures + 1 : 0;
    state.radarIncomplete = incomplete;
    state.liveLoading = false;
    describe();
  }

  /** One zone name per line is enough, so it goes on the last time. */
  function stepText({ radar, clouds }) {
    return [
      radar && t('map.radarAt', { time: (clouds ? clockTimeBare : clockTime)(radar) }),
      clouds && t('map.cloudsAt', { time: clockTime(clouds) }),
    ]
      .filter(Boolean)
      .join(' · ');
  }

  async function togglePlay() {
    const mine = ui;
    const { live } = mine;
    if (live.player.playing) {
      live.player.pause();
      return;
    }
    syncPlayButton(false, 0, 1);
    // Noted on this map, not for all of them: a map that was replaced finishes
    // late, and must not report that the loop of the new one is ready.
    mine.preparing = true;
    try {
      await live.prepare();
      if (state.mode === 'live' && ui?.live === live) live.player.play();
    } catch {
      // The map may have been built again meanwhile, and its button with it.
      if (ui?.live === live) syncPlayButton(false);
    } finally {
      mine.preparing = false;
    }
  }

  function syncPlayButton(playing, done, total) {
    const button = $('#mapPlay');
    if (!button) return;
    const loading = total > 0 && done < total;
    button.disabled = loading;
    const text = loading
      ? t('map.loadingFrames', { percent: Math.round((100 * done) / total) })
      : t(playing ? 'map.pause' : 'map.play');
    button.replaceChildren(icon(playing ? 'pause-fill' : 'play-fill'), el('span', { text }));
  }

  function syncTimeline() {
    const slider = $('#mapTime');
    const { step } = state;
    if (!slider || !step) return;
    slider.max = String(Math.max(0, step.count - 1));
    slider.value = String(step.index);
    slider.disabled = step.count < 2;
    slider.setAttribute('aria-valuetext', stepText(step));
  }

  /* ---------------- warnings ---------------- */

  function drawWarnings() {
    if (!ui?.live) return;
    const known = new Set(state.region.map(({ properties }) => properties.id));
    const local = state.alerts
      .filter((alert) => alert.shape && !known.has(alert.id))
      .map((alert) => alert.feature);
    const drawn = warningShapes([...state.region, ...local], warningLabel);
    const outlines = countyShapes(state.alerts, counties, warningLabel);
    state.shapes = [...outlines, ...drawn];
    ui.map.getSource('warnings').setData(collection(state.shapes));
    ui.map.getSource('motion').setData(collection(motionShapes(state.region, motionLabel)));
    describeWarnings();
  }

  async function refreshWarnings() {
    const mine = ui;
    // The weather service can take half a minute, and asking twice does not speed it up.
    if (!mine || mine.askingForWarnings) return;
    mine.askingForWarnings = true;
    state.warningsAsked = Date.now();
    try {
      state.region = await loadRegionWarnings(mine.work.signal);
      state.warningsAt = Date.now();
      state.warningsFailed = false;
      state.warningFailures = 0;
    } catch {
      // Called off because the map was built again, for example in another language.
      if (ui !== mine) return;
      state.warningsFailed = true;
      state.warningFailures += 1;
    } finally {
      mine.askingForWarnings = false;
    }
    // Drawn either way, so that warnings disappear when their time is up.
    drawWarnings();
  }

  /** The box around an alert: its drawn shape, or all of its counties together. */
  function areaOf({ shape, codes }) {
    if (shape) return boundsOf(shape);
    const covered = counties.features.filter(
      ({ properties: { code, zone } }) => codes.includes(code) || codes.includes(zone),
    );
    return boundsOf({ coordinates: covered.map(({ geometry }) => geometry.coordinates) });
  }

  function describeWarnings() {
    summarizeWarnings();
    listWarnings();
  }

  function summarizeWarnings() {
    const { summary } = nodes;
    if (state.warningsFailed || state.warningsAt === null) {
      const at = state.warningsAt;
      summary.textContent = !state.warningsFailed
        ? t('map.warningsLoading')
        : at
          ? t('map.warningsOld', { time: clockTime(at) })
          : t('map.warningsUnknown');
      summary.classList.toggle('is-problem', state.warningsFailed);
      return;
    }
    const drawn = (state.shapes ?? []).filter(({ properties }) => properties.exact);
    const { counts, total, here } = summarize(drawn, state.city);
    const kinds = ['tornado', 'storm', 'flood', 'other']
      .filter((kind) => counts[kind])
      .map((kind) => t(`map.count.${kind}`, { n: counts[kind] }));
    summary.classList.remove('is-problem');
    summary.textContent = [
      total ? t('map.warningsNow', { list: kinds.join(', ') }) : t('map.warningsNone'),
      here.length
        ? t('map.cityInside', {
            city: state.city.name,
            list: here.map(({ properties }) => properties.label).join('; '),
          })
        : total && t('map.cityOutside', { city: state.city.name }),
      describePlace(state.place, drawn, total),
    ]
      .filter(Boolean)
      .join(' ');
  }

  /**
   * Everything the map draws as a warning, once more as a list: for readers
   * who cannot use a map, and for the keyboard, which cannot click a shape.
   */
  function listWarnings() {
    const items = nodes.list && $('ul', nodes.list);
    if (!items) return;
    const shown = (state.shapes ?? [])
      .map(({ properties }) => properties)
      // An alert for whole counties is outlined once per county and listed once.
      .filter(({ exact, named }) => exact || named)
      .sort((a, b) => a.order - b.order || (a.end ?? Infinity) - (b.end ?? Infinity));
    const none = nodes.summary.textContent;
    // Drawn again only when something changed, so a reader's place in it is kept.
    const key = JSON.stringify(
      shown.length ? shown.map(({ id, label, sent }) => [id, label, sent]) : none,
    );
    if (items.dataset.shown === key) return;
    items.dataset.shown = key;
    items.replaceChildren(
      ...(shown.length
        ? shown.map(({ label, event, area, exact, office, sent, link }) =>
            el('li', {}, [
              el('strong', { text: label }),
              getLanguage() !== 'en' && el('span', { lang: 'en', text: ` (${event})` }),
              area && el('p', { text: area }),
              !exact && el('p', { text: t('map.wholeCounty') }),
              issuedBy({ office, sent }),
              link && el('p', {}, [officialText(link)]),
            ]),
          )
        : [el('li', { text: none })]),
    );
  }

  function bindWarningClicks(map) {
    for (const layer of ['warning-fill', 'zone-line']) {
      map.on('click', layer, ({ lngLat, features }) => {
        // Where warnings overlap, open the most serious one.
        const [top] = [...features].sort((a, b) => a.properties.order - b.properties.order);
        openPopup(lngLat, top.properties);
      });
      map.on('mouseenter', layer, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', layer, () => {
        map.getCanvas().style.cursor = '';
      });
    }
  }

  function openPopup(at, { id, event, area, label, exact, office, sent, link }) {
    ui.popup?.remove();
    const read = el('button', { class: 'text-button', type: 'button' }, [t('map.readAlert')]);
    const body = el('div', { class: 'map-popup' }, [
      el('strong', { text: label }),
      getLanguage() === 'en' ? null : el('p', { text: event, lang: 'en' }),
      area && el('p', { text: area }),
      !exact && el('p', { text: t('map.wholeCounty') }),
      // Every alert names the office that issued it and links to its full text.
      issuedBy({ office, sent }),
      el('div', { class: 'map-popup-actions' }, [
        state.alerts.some((alert) => alert.id === id) && read,
        link && officialText(link, { class: 'text-button' }),
      ]),
    ]);
    read.addEventListener('click', () => {
      ui.popup?.remove();
      onAlert(id);
    });
    ui.popup = new maplibregl.Popup({ maxWidth: '280px' })
      .setLngLat(at)
      .setDOMContent(body)
      .addTo(ui.map);
  }

  /* ---------------- dated photos ---------------- */

  async function findNewestPass() {
    if (state.newest || !canReadFiles) return;
    try {
      const pass = bestPass(await recentPasses(ui.work.signal));
      state.newest = pass && passScene(pass);
    } catch {
      state.newest = null;
    }
    if (ui && state.mode !== 'live') renderControls();
  }

  async function showScene(scene) {
    state.scene = scene;
    renderControls();
    const shown = ui.scenes.show(scene);
    describe();
    await shown;
    // Until here the label said that the picture was on its way.
    describe();
  }

  /** Turns a menu value such as "aerial-2010" or "day-2024-05-10" into a scene. */
  async function sceneFor(choice, signal) {
    if (choice === 'newest') return state.newest;
    if (choice.startsWith('day-')) return passScene(await passOn(choice.slice(4), signal));
    return aerialScene(Number(choice.slice(7)));
  }

  /* ---------------- before and after ---------------- */

  async function enterCompare() {
    const container = el('div', { class: 'map-canvas map-upper' });
    ui.lower.after(container);
    stage.classList.add('is-comparing');
    const camera = { center: ui.map.getCenter().toArray(), zoom: ui.map.getZoom() };
    const map = createMap(container, { ...camera, interactive: false });
    const upper = {
      map,
      container,
      gaps: watchGaps(map, describe, (id) => switchedOn(id) ?? upper.scenes?.wants(id) ?? true),
      unlink: linkMaps(ui.map, map),
      swipe: null,
      scenes: null,
    };
    ui.upper = upper;
    upper.swipe = createSwipe(stage, container, {
      label: t('map.swipe'),
      valueText: (percent) => t('map.swipeValue', { percent }),
    });
    findNewestPass();
    await styleReady(map);
    if (ui?.upper !== upper) return;
    upper.scenes = createSceneLayers(map, IMAGERY_TOP);
    showLayers();
    await applyCompare();
  }

  function leaveCompare() {
    const upper = ui?.upper;
    if (!upper) return;
    ui.upper = null;
    upper.unlink();
    upper.swipe.remove();
    upper.map.remove();
    upper.container.remove();
    stage.classList.remove('is-comparing');
    ui.chipTo.hidden = true;
    ui.map.getSource('tracks')?.setData(collection([]));
  }

  async function applyCompare() {
    const { upper, scenes, map, work } = ui;
    if (!upper?.scenes) return;
    const { from, to, preset } = state;
    const tracks = collection(preset?.tracks ? tornadoes.features : []);
    map.getSource('tracks').setData(tracks);
    upper.map.getSource('tracks').setData(tracks);
    try {
      const [left, right] = await Promise.all([
        sceneFor(from, work.signal),
        sceneFor(to, work.signal),
      ]);
      // Another choice may have been made while the search was running.
      if (ui?.upper !== upper || state.from !== from || state.to !== to) return;
      state.compareFailed = false;
      upper.left = left;
      upper.right = right;
      scenes.show(left).then(describe);
      upper.scenes.show(right).then(describe);
    } catch {
      // A search that fails late must not call a newer choice failed.
      if (ui?.upper !== upper || state.from !== from || state.to !== to) return;
      state.compareFailed = true;
    }
    describe();
  }

  function choosePreset(preset) {
    Object.assign(state, { preset, from: preset.from, to: preset.to });
    renderControls();
    ui.upper?.swipe.place(50);
    ui.map.jumpTo({ center: preset.center, zoom: preset.zoom, bearing: 0, pitch: 0 });
    applyCompare();
  }

  /* ---------------- words on the map ---------------- */

  function sceneText(scene) {
    if (!scene) return '';
    const { lng, lat } = ui.map.getCenter();
    const year = scene.year;
    if (ui.map.getZoom() < sceneMinZoom(scene)) {
      return year ? t('map.zoomForPhotos', { year }) : t('map.zoomForPass');
    }
    const info = sceneInfo(scene, lng, lat);
    if (!info) return t('map.noPhoto', { year });
    return t(year ? 'map.photoOf' : 'map.passOf', {
      date: calendarDay(info.takenAt),
      detail: detail(info.metres),
    });
  }

  function describe() {
    if (!ui) return;
    const { chip, chipTo, upper } = ui;
    chip.classList.remove('is-past', 'is-problem');
    if (state.mode === 'live') {
      describeLive(chip);
    } else if (state.mode === 'photos') {
      describeScene(chip, state.scene, ui);
    } else if (state.compareFailed) {
      write(chip, [], [t('map.compareFailed')]);
      write(chipTo, []);
    } else {
      describeScene(chip, upper?.left, ui);
      describeScene(chipTo, upper?.right, upper);
    }
  }

  /** Fills a label on the map. Problems come last and change its colour. */
  function write(chip, facts, problems = []) {
    chip.textContent = [...facts, ...problems].filter(Boolean).join(' · ');
    chip.classList.toggle('is-problem', problems.some(Boolean));
    chip.hidden = !chip.textContent;
  }

  /** @param {{ gaps?: object, scenes?: object }} [side] the map that draws this scene */
  function describeScene(chip, scene, side) {
    // The picture before stays up until the one that was asked for has come,
    // and must not be given its date meanwhile.
    const coming = scene && side?.scenes?.loading && ui.map.getZoom() >= sceneMinZoom(scene);
    if (coming) {
      write(chip, [t('map.sceneLoading')]);
      return;
    }
    const holes = scene && side?.gaps?.has(scene.id);
    write(chip, [sceneText(scene)], [holes && t('map.photoGaps')]);
  }

  function describeLive(chip) {
    const { step, layers } = state;
    if (!step?.radar && !step?.clouds) {
      // With both layers off there is no picture, so there is nothing to say about one.
      if (!layers.radar && !layers.clouds) write(chip, []);
      else if (state.liveLoading) write(chip, [t('map.loading')]);
      else write(chip, [], [t('map.liveFailed')]);
      return;
    }
    // A paused loop must never pass for the current weather.
    const past = !step.isNewest;
    const late = !past && step.radar && Date.now() - step.radar > LATE_RADAR;
    write(
      chip,
      [stepText(step), past && ago(step.radar ?? step.clouds)],
      [
        late && t('map.radarLate'),
        // Without these, a sky with no radar in it would look like dry weather.
        layers.radar && !step.radar && t('map.radarNone'),
        step.radar && ui.gaps.has(radarLayer(step.radar)) && t('map.radarGaps'),
        // The count of radars is only known for the newest picture.
        !past && step.radar && state.radarIncomplete && t('map.radarMissing'),
      ],
    );
    chip.classList.toggle('is-past', past);
  }

  function buildLegend() {
    return el('div', { class: 'map-legend' }, [
      el('span', { class: 'map-legend-title', text: t('map.legend') }),
      el(
        'div',
        { class: 'map-legend-scale' },
        RADAR_SCALE.map(({ color, word }) => {
          const swatch = el('i', { class: 'swatch' });
          swatch.style.backgroundColor = color;
          const text = word && t(`map.rain.${word}`);
          return el('span', {}, [swatch, word && el('span', { class: `word-${word}`, text })]);
        }),
      ),
    ]);
  }

  /* ---------------- controls under the map ---------------- */

  /** Draws controls again and leaves the keyboard on the one it was on. */
  function redraw(node, children) {
    const active = document.activeElement;
    const key = node.contains(active) && active.dataset.key;
    node.replaceChildren(...children);
    if (!key) return;
    const same = [...node.querySelectorAll('[data-key]')].find(
      (other) => other.dataset.key === key,
    );
    same?.focus({ preventScroll: true });
  }

  const toggle = (label, pressed, onClick, iconName) => {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'map-toggle',
        'aria-pressed': String(pressed),
        dataset: { key: label },
      },
      [iconName && icon(iconName), el('span', { text: label })],
    );
    button.addEventListener('click', () => onClick(button));
    return button;
  };

  const group = (label, children, className = '') =>
    el('div', { class: `map-group ${className}`, role: 'group', 'aria-label': label }, children);

  function renderModes() {
    const icons = { live: 'broadcast-pin', photos: 'image', compare: 'layout-split' };
    redraw(
      nodes.modes,
      MODES.map((mode) =>
        toggle(t(`map.mode.${mode}`), mode === state.mode, () => setMode(mode), icons[mode]),
      ),
    );
  }

  function layerToggle(name, iconName) {
    return toggle(
      t(`map.layer.${name}`),
      state.layers[name],
      (button) => {
        const on = !state.layers[name];
        state.layers[name] = on;
        button.setAttribute('aria-pressed', String(on));
        if (name === 'radar' || name === 'clouds') ui.live.setLayer(name, on);
        ui.legend.hidden = state.mode !== 'live' || !state.layers.radar;
        showLayers();
      },
      iconName,
    );
  }

  function liveControls() {
    const play = el('button', { type: 'button', id: 'mapPlay', class: 'map-play' });
    play.addEventListener('click', togglePlay);
    const slider = el('input', {
      type: 'range',
      id: 'mapTime',
      class: 'map-time',
      min: '0',
      max: '0',
      step: '1',
      'aria-label': t('map.time'),
    });
    slider.addEventListener('input', () => {
      ui.live.prepare().catch(() => {});
      ui.live.player.seek(Number(slider.value));
    });
    const go = (view) => () => {
      ui.map.flyTo({ ...view, bearing: 0, pitch: 0 });
    };
    return [
      el('div', { class: 'map-row map-player' }, [play, slider]),
      el('div', { class: 'map-row' }, [
        group(t('map.show'), [
          layerToggle('radar', 'broadcast'),
          layerToggle('clouds', 'cloud'),
          layerToggle('warnings', 'exclamation-triangle'),
          layerToggle('names', 'signpost-2'),
        ]),
        group(
          t('map.goTo'),
          [
            el('button', { type: 'button', class: 'map-go', onClick: go(VIEWS.region) }, [
              t('map.view.region'),
            ]),
            el('button', { type: 'button', class: 'map-go', onClick: go(VIEWS.home) }, [
              t('map.view.home'),
            ]),
            el(
              'button',
              {
                type: 'button',
                class: 'map-go',
                onClick: () =>
                  ui.map.flyTo({
                    center: [state.city.lon, state.city.lat],
                    zoom: 12,
                    bearing: 0,
                    pitch: 0,
                  }),
              },
              [state.city.name],
            ),
          ],
          'map-group-end',
        ),
      ]),
      // People misread radar most when it matters most.
      el('p', { class: 'map-caption', text: t('map.radarNote') }),
    ];
  }

  function photoControls() {
    const { scene, newest } = state;
    const buttons = AERIAL_YEARS.map((year) =>
      toggle(String(year), scene.year === year, () => showScene(aerialScene(year))),
    );
    if (newest) {
      buttons.unshift(
        toggle(
          t('map.newestPass', { date: calendarDay(newest.pass.takenAt) }),
          scene.id === newest.id,
          () => showScene(newest),
          'globe-americas',
        ),
      );
    }
    return [
      el('div', { class: 'map-row' }, [
        group(t('map.pickYear'), buttons),
        group(t('map.show'), [layerToggle('names', 'signpost-2')], 'map-group-end'),
      ]),
      el('p', { class: 'map-caption', text: t('map.photosHelp') }),
    ];
  }

  function compareControls() {
    const options = [
      ...(state.newest
        ? [['newest', t('map.newestPass', { date: calendarDay(state.newest.pass.takenAt) })]]
        : []),
      ...AERIAL_YEARS.map((year) => [`aerial-${year}`, t('map.aerialOption', { year })]),
      ...['2024-06-14', '2024-05-10'].map((day) => [
        `day-${day}`,
        t('map.passOption', { date: calendarDay(Date.parse(`${day}T17:00:00Z`)) }),
      ]),
    ];
    const picker = (side) => {
      const select = el(
        'select',
        { class: 'control-input', dataset: { key: side } },
        options.map(([value, text]) =>
          el('option', { value, selected: state[side] === value }, [text]),
        ),
      );
      select.addEventListener('change', () => {
        state[side] = select.value;
        applyCompare();
      });
      return el('label', { class: 'control' }, [
        el('span', { class: 'control-label', text: t(`map.${side}`) }),
        select,
      ]);
    };
    return [
      el('div', { class: 'map-row' }, [
        group(
          t('map.pickPlace'),
          PRESETS.map((preset) =>
            toggle(t(`map.place.${preset.id}`), preset === state.preset, () =>
              choosePreset(preset),
            ),
          ),
          'map-places',
        ),
      ]),
      el('p', { class: 'map-caption', text: t(`map.about.${state.preset.id}`) }),
      el('div', { class: 'map-row' }, [
        picker('from'),
        picker('to'),
        layerToggle('names', 'signpost-2'),
      ]),
    ];
  }

  function renderControls() {
    const rows = { live: liveControls, photos: photoControls, compare: compareControls }[
      state.mode
    ]();
    redraw(nodes.controls, rows);
    if (state.mode === 'live') {
      syncPlayButton(ui.live.player.playing);
      syncTimeline();
    }
  }

  /* ---------------- keeping it current ---------------- */

  function fillGaps(options) {
    ui?.gaps.retry(options);
    ui?.upper?.gaps.retry(options);
  }

  function startClocks(signal) {
    refreshWarnings();
    const due = (last, every) => !last || Date.now() - last >= every - 1000;
    const tick = () => {
      if (document.hidden || !ui) return;
      fillGaps();
      // A source that is down is asked less and less often, not on every tick.
      if (due(state.warningsAsked, waitFor(REFRESH_WARNINGS, state.warningFailures))) {
        refreshWarnings();
      } else {
        drawWarnings();
      }
      const busy = ui.live.player.playing || ui.preparing;
      const wanted = due(state.liveAt, waitFor(REFRESH_LIVE, state.liveFailures));
      if (state.mode === 'live' && wanted && !busy) refreshLive();
      else describe();
    };
    const timer = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick, { signal });
    signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }

  await build();

  return {
    setCity(next) {
      state.city = next;
      if (!ui?.live) return;
      ui.map.getSource('city').setData(cityPoint());
      describeWarnings();
      renderControls();
      if (state.mode === 'photos') {
        ui.map.flyTo({
          center: [next.lon, next.lat],
          zoom: Math.max(ui.map.getZoom(), PHOTO_ZOOM),
        });
      } else {
        delete state.cameras.photos;
      }
    },

    /** @param {object[]} alerts the same list the alerts panel shows */
    setAlerts(alerts) {
      state.alerts = alerts;
      drawWarnings();
    },

    /** Moves the live map to one alert. */
    async focusAlert(id) {
      await setMode('live');
      const alert = state.alerts.find((other) => other.id === id);
      if (!alert || !ui) return false;
      ui.map.fitBounds(areaOf(alert), { padding: 50, maxZoom: 10.5 });
      stage.scrollIntoView({ block: 'center' });
      return true;
    },

    /** Asks for everything again, for example when the connection is back. */
    refresh() {
      fillGaps({ anew: true });
      refreshWarnings();
      refreshLive();
    },

    /** Names, buttons and help texts are part of the map, so a new language rebuilds it. */
    async setLanguage() {
      if (ui) rememberCamera();
      destroy();
      await build();
    },

    destroy,
  };
}
