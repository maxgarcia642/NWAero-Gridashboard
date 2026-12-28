/**
 * Tests for how the map is brought in: after the panels that matter more, on
 * request for a reader who is saving data, and with a still picture in its
 * place where it cannot run at all.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import en from '../src/i18n/en.js';
import es from '../src/i18n/es.js';
import { setLanguage } from '../src/i18n/index.js';
import { mountMap, waitsForPress } from '../src/panels/map.js';
import { openPage } from './helpers.js';

const { createMapPanel } = vi.hoisted(() => ({ createMapPanel: vi.fn() }));
vi.mock('../src/map/index.js', () => ({ createMapPanel }));

const ALERTS = [{ id: 'one' }];
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const stage = () => document.getElementById('mapStage');
/** The lines under the map are hidden by this class while there is no map to describe. */
const withoutMap = () => document.getElementById('mapPanel').classList.contains('is-without-map');
const mount = (options) =>
  mountMap({ getCity: () => ({ id: 'rog' }), onAlert: () => true, ...options });

function panel() {
  return {
    setAlerts: vi.fn(),
    setCity: vi.fn(),
    setLanguage: vi.fn(),
    focusAlert: vi.fn(async () => true),
  };
}

const noWebGL2 = () =>
  Object.assign(new Error('WebGL2 is required'), { name: 'GPUInitializationError' });

beforeEach(() => {
  openPage();
  setLanguage('en');
  createMapPanel.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('mountMap', () => {
  it('lets alerts and weather go first, then hands over what arrived meanwhile', async () => {
    const map = panel();
    createMapPanel.mockResolvedValue(map);
    let go;
    const mounted = mount({
      ready: new Promise((resolve) => {
        go = resolve;
      }),
    });
    mounted.setAlerts(ALERTS);
    await settled();
    expect(createMapPanel).not.toHaveBeenCalled();
    go();
    await settled();
    expect(createMapPanel).toHaveBeenCalledOnce();
    expect(map.setAlerts).toHaveBeenCalledWith(ALERTS);
    // The city is still the one the map was made for.
    expect(map.setCity).not.toHaveBeenCalled();
    expect(withoutMap()).toBe(false);
  });

  it('moves to a city that was chosen while the map was on its way', async () => {
    const map = panel();
    let arrive;
    createMapPanel.mockReturnValue(
      new Promise((resolve) => {
        arrive = () => resolve(map);
      }),
    );
    let city = { id: 'rog' };
    mount({ getCity: () => city });
    await settled();
    expect(createMapPanel.mock.calls[0][0].city).toEqual({ id: 'rog' });
    city = { id: 'fay' };
    arrive();
    await settled();
    expect(map.setCity).toHaveBeenCalledWith({ id: 'fay' });
  });

  it('shows one still radar picture and the way to the alerts where the browser has no WebGL2', async () => {
    createMapPanel.mockRejectedValue(noWebGL2());
    mount();
    await settled();
    expect(stage().textContent).toContain(en['map.unsupported']);
    // A still picture: a loop that nobody can pause is a problem for some readers.
    const picture = stage().querySelector('img');
    expect(picture.src).toContain('https://radar.weather.gov/ridge/standard/KSRX_0.gif');
    expect(picture.alt).toBe(en['map.fallbackAlt']);
    expect(stage().textContent).toContain(en['map.fallbackAlerts']);
    const link = stage().querySelector('a');
    expect(link.href).toBe('https://radar.weather.gov/station/ksrx/standard');
    expect(link.rel).toBe('noopener noreferrer');
    // Trying again cannot give this browser WebGL2, so no button offers it.
    expect(stage().querySelector('button')).toBeNull();
    expect(withoutMap()).toBe(true);
  });

  it('offers another try after any other failure', async () => {
    createMapPanel.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const map = panel();
    createMapPanel.mockResolvedValueOnce(map);
    const mounted = mount();
    mounted.setAlerts(ALERTS);
    await settled();
    expect(stage().textContent).toContain(en['map.failed']);
    expect(withoutMap()).toBe(true);
    stage().querySelector('button').click();
    await settled();
    expect(createMapPanel).toHaveBeenCalledTimes(2);
    expect(map.setAlerts).toHaveBeenCalledWith(ALERTS);
    expect(withoutMap()).toBe(false);
  });

  it('takes "Show on map" as another try, and leaves no stand-in behind when it works', async () => {
    createMapPanel.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const map = panel();
    createMapPanel.mockResolvedValueOnce(map);
    Element.prototype.scrollIntoView ??= vi.fn();
    const mounted = mount();
    await settled();
    expect(withoutMap()).toBe(true);
    await expect(mounted.focusAlert('one')).resolves.toBe(true);
    expect(map.focusAlert).toHaveBeenCalledWith('one');
    expect(withoutMap()).toBe(false);
    // A stand-in that is still thought to be up would be drawn again here, over the map.
    mounted.setLanguage();
    expect(stage().textContent).not.toContain(en['map.failed']);
    expect(withoutMap()).toBe(false);
  });

  it('does not try again for "Show on map" where the browser has no WebGL2', async () => {
    createMapPanel.mockRejectedValue(noWebGL2());
    Element.prototype.scrollIntoView ??= vi.fn();
    const mounted = mount();
    await settled();
    await expect(mounted.focusAlert('one')).resolves.toBe(false);
    expect(createMapPanel).toHaveBeenCalledOnce();
    expect(stage().textContent).toContain(en['map.unsupported']);
    expect(withoutMap()).toBe(true);
  });

  it('says what went wrong in the language of the moment', async () => {
    createMapPanel.mockRejectedValue(new TypeError('Failed to fetch'));
    const mounted = mount();
    await settled();
    setLanguage('es');
    mounted.setLanguage();
    expect(stage().textContent).toContain(es['map.failed']);
    expect(stage().querySelector('img').alt).toBe(es['map.fallbackAlt']);
  });
});

describe('a map that waits to be asked for', () => {
  const saveData = (value) =>
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: value },
      configurable: true,
    });

  afterEach(() => {
    delete navigator.connection;
    CONFIG.MAP_ON_REQUEST = false;
  });

  it('is the exception: without a reason, the map loads by itself', () => {
    expect(waitsForPress()).toBe(false);
    saveData(false);
    expect(waitsForPress()).toBe(false);
  });

  it('downloads nothing for a reader who is saving data, until they press the button', async () => {
    saveData(true);
    expect(waitsForPress()).toBe(true);
    const map = panel();
    createMapPanel.mockResolvedValue(map);
    const mounted = mount();
    mounted.setAlerts(ALERTS);
    await settled();
    expect(createMapPanel).not.toHaveBeenCalled();
    expect(stage().textContent).toContain(en['map.onRequest']);
    expect(stage().querySelector('img')).toBeNull();
    expect(withoutMap()).toBe(true);

    stage().querySelector('button').click();
    await settled();
    expect(createMapPanel).toHaveBeenCalledOnce();
    expect(map.setAlerts).toHaveBeenCalledWith(ALERTS);
    expect(withoutMap()).toBe(false);
  });

  it('does the same for everybody while the site is set to save its budget', async () => {
    CONFIG.MAP_ON_REQUEST = true;
    createMapPanel.mockResolvedValue(panel());
    mount();
    await settled();
    expect(createMapPanel).not.toHaveBeenCalled();
    expect(stage().querySelector('button').textContent).toBe(en['map.loadNow']);
  });

  it('takes "Show on map" as that press', async () => {
    saveData(true);
    const map = panel();
    createMapPanel.mockResolvedValue(map);
    Element.prototype.scrollIntoView ??= vi.fn();
    const mounted = mount();
    await expect(mounted.focusAlert('one')).resolves.toBe(true);
    expect(map.focusAlert).toHaveBeenCalledWith('one');
    expect(stage().querySelector('button')).toBeNull();
    expect(withoutMap()).toBe(false);
  });

  it('offers the button in the language of the moment', () => {
    saveData(true);
    const mounted = mount();
    setLanguage('es');
    mounted.setLanguage();
    expect(stage().querySelector('button').textContent).toBe(es['map.loadNow']);
    expect(stage().textContent).toContain(es['map.onRequest']);
  });
});
