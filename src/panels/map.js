/**
 * Brings in the satellite map when its panel comes near the screen. The map is
 * by far the largest part of the site, so nothing else waits for it.
 *
 * Where it cannot run, one still radar picture from the weather service takes
 * its place. A reader whose browser asks sites to save data gets a button, and
 * the map loads when they press it. So does everyone while MAP_ON_REQUEST is on.
 */

import { CONFIG } from '../core/config.js';
import { $, el, outsideLink } from '../core/dom.js';
import { getLanguage, t } from '../i18n/index.js';

const RADAR_PAGE = 'https://radar.weather.gov/station/ksrx/standard';

/** True when the map should wait until somebody asks for it. */
export const waitsForPress = () =>
  CONFIG.MAP_ON_REQUEST || globalThis.navigator?.connection?.saveData === true;

/**
 * @param {{ getCity: () => object, onAlert: (id: string) => boolean, ready?: Promise }} options
 *   ready settles once the panels that matter more have had their turn
 */
export function mountMap({ getCity, onAlert, ready }) {
  const stage = $('#mapStage');
  const section = stage.closest('section');
  let panel = null;
  let loading = null;
  let alerts = [];
  /** What stands in for the map: a text key of the reason, 'button', or null. */
  let instead = null;

  /** The lines and controls under the map only make sense with a map above them. */
  function show(standIn, ...children) {
    instead = standIn;
    section?.classList.toggle('is-without-map', standIn !== null);
    stage.replaceChildren(...children);
  }

  const showLoading = () =>
    show(null, el('p', { class: 'map-placeholder', text: t('map.loading') }));

  function showFallback(key) {
    const again = el('button', { type: 'button', class: 'text-button', text: t('map.retry') });
    again.addEventListener('click', () => {
      showLoading();
      start();
    });
    show(
      key,
      el('div', { class: 'map-fallback' }, [
        el('p', { text: t(key) }),
        // A still picture. A loop that nobody can stop is a problem for some readers.
        el('img', {
          src: `${CONFIG.RADAR_STILL}?t=${Math.floor(Date.now() / 300_000)}`,
          alt: t('map.fallbackAlt'),
        }),
        el('p', { text: t('map.fallbackAlerts') }),
        el('p', {}, [outsideLink(RADAR_PAGE, t('map.fallbackLink'), { arrow: true })]),
        key === 'map.failed' && again,
      ]),
    );
  }

  function showButton() {
    const go = el('button', { type: 'button', class: 'action-link', text: t('map.loadNow') });
    go.addEventListener('click', () => {
      showLoading();
      start();
    });
    show(
      'button',
      el('div', { class: 'map-fallback' }, [el('p', { text: t('map.onRequest') }), go]),
    );
  }

  async function load() {
    try {
      // Starting the map freezes the page for a moment. Until then it only downloads.
      const [{ createMapPanel }] = await Promise.all([import('../map/index.js'), ready]);
      const language = getLanguage();
      const city = getCity();
      panel = await createMapPanel({ city, onAlert });
      // Whatever changed while the map was loading is applied now.
      panel.setAlerts(alerts);
      if (getCity().id !== city.id) panel.setCity(getCity());
      if (getLanguage() !== language) await panel.setLanguage();
      return panel;
    } catch (error) {
      console.error('The map could not start', error);
      // The name of MapLibre's own error for a browser without WebGL2.
      showFallback(error?.name === 'GPUInitializationError' ? 'map.unsupported' : 'map.failed');
      return null;
    }
  }

  const start = () => {
    loading ??= load().then((result) => {
      if (!result) loading = null;
      return result;
    });
    return loading;
  };

  /** Draws the stand-in again, for example in another language. */
  function redraw() {
    if (instead === 'button') showButton();
    else if (instead) showFallback(instead);
  }

  if (waitsForPress()) {
    showButton();
  } else if (globalThis.IntersectionObserver) {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        start();
      },
      { rootMargin: '300px' },
    );
    observer.observe(stage);
  } else {
    start();
  }

  return {
    setCity: (city) => panel?.setCity(city),
    setAlerts(list) {
      alerts = list;
      panel?.setAlerts(list);
    },
    setLanguage() {
      redraw();
      return panel?.setLanguage();
    },
    refresh() {
      redraw();
      panel?.refresh();
    },
    async focusAlert(id) {
      // This browser cannot draw the map, and asking once more does not change that.
      const possible = instead !== 'map.unsupported';
      // "Show on map" is somebody asking for the map: it counts as the button,
      // and as "Try again" after a failure. The stand-in goes first either way,
      // or the next redraw would put it back over a map that did load.
      if (instead && possible) showLoading();
      stage.scrollIntoView({ block: 'center' });
      return possible ? ((await start())?.focusAlert(id) ?? false) : false;
    },
  };
}
