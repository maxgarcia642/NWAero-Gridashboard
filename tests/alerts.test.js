/**
 * Tests for the alerts panel, with real alerts from the night of December 22,
 * 2026. The distances were checked by hand against the drawn shapes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cityById } from '../src/core/config.js';
import { setLanguage } from '../src/i18n/index.js';
import {
  HOME_OFFICE_PAGE,
  issuedBy,
  NWS_PAGE,
  officialLink,
  sourceOf,
} from '../src/panels/alert-source.js';
import {
  alertsFor,
  createWatcher,
  loadAlerts,
  openAlert,
  readAlert,
  renderAlerts,
  renderAlertsError,
} from '../src/panels/alerts.js';
import saved from './fixtures/alerts.json';
import { openPage, STORM_NIGHT, stubNetwork } from './helpers.js';

const ALERT_TEXT = 'https://forecast.weather.gov/wwamap/wwatxtget.php';
const springdale = cityById('spr');
const rogers = cityById('rog');
const options = { onShowOnMap: vi.fn() };
const byKey = (key) => saved.features.find((f) => f.properties.parameters.VTEC[0].includes(key));
const list = () => document.querySelector('#alertList');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: STORM_NIGHT });
  openPage();
  renderAlertsError(null, null, options); // Forgets what an earlier test has drawn.
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLanguage('en');
});

describe('which alerts concern a city', () => {
  it.each([
    ['rog', 0, true],
    ['ben', 2.7, true], // The edge reaches into the city limits.
    ['spr', 4.4, false],
    ['fay', 12.5, false],
  ])('measures the Rogers tornado warning from %s: %s miles', (id, miles, here) => {
    const alert = readAlert(byKey('TO.W.0085'), cityById(id));
    expect(alert.miles).toBeCloseTo(miles, 1);
    expect(alert.here).toBe(here);
  });

  it.each(['fay', 'spr', 'rog', 'ben'])('counts a county-wide watch for %s', (id) => {
    expect(readAlert(byKey('TO.A.0734'), cityById(id))).toMatchObject({ here: true, miles: 0 });
  });

  it('claims no distance when an alert for another county has no drawn area', () => {
    const properties = { event: 'Wind Advisory', geocode: { UGC: ['ARZ002'] } };
    expect(readAlert({ id: 'x', properties }, springdale)).toMatchObject({
      here: false,
      miles: null,
    });
  });
});

describe('the alert list', () => {
  const load = async (city, features = saved.features) => {
    stubNetwork([['alerts/active', { features }]]);
    return alertsFor(city, await loadAlerts()).alerts.map(({ key }) => key.slice(5));
  };

  it('asks for all four counties, by county and by forecast zone', async () => {
    const requests = stubNetwork([['alerts/active', saved]]);
    await loadAlerts();
    for (const code of ['ARC007', 'ARC143', 'ARC015', 'ARC087', 'ARZ001', 'ARZ010']) {
      expect(requests[0].url).toContain(code);
    }
  });

  it('puts this city first, and the most dangerous alert at the top', async () => {
    await expect(load(rogers)).resolves.toEqual([
      'TO.W.0084',
      'TO.W.0085',
      'SV.W.0438',
      'TO.A.0734',
      'SV.W.0437',
    ]);
  });

  it('drops alerts whose time is up, even if the server still lists them', async () => {
    vi.setSystemTime(STORM_NIGHT + 10 * 60_000);
    await expect(load(rogers)).resolves.toEqual(['TO.W.0085', 'SV.W.0438', 'TO.A.0734']);
  });

  it('shows a warning once when several messages about it are in the list', async () => {
    const update = structuredClone(byKey('TO.W.0084'));
    update.properties.id += '.update';
    await expect(load(rogers, [...saved.features, update])).resolves.toHaveLength(5);
  });

  it('shows the message that was sent last when two about one warning are equally close', () => {
    const first = structuredClone(byKey('TO.W.0084'));
    first.properties.sent = '2026-12-22T22:40:00-06:00';
    const update = structuredClone(first);
    Object.assign(update.properties, {
      id: `${first.properties.id}.update`,
      sent: '2026-12-22T22:52:00-06:00',
    });
    // Whichever of the two the weather service lists first.
    for (const features of [
      [first, update],
      [update, first],
    ]) {
      const { alerts } = alertsFor(rogers, { features });
      expect(alerts.map(({ id }) => id)).toEqual([update.properties.id]);
    }
  });

  // Shaped like the messages on the national list on December 24, 2026. Each
  // still had its old end time, hours away, and the status of a real alert.
  it.each([
    ['is marked as past', { urgency: 'Past' }, 'CON'],
    ['has a code that says cancelled', {}, 'CAN'],
    ['has a code that says replaced by a more serious one', {}, 'UPG'],
    ['is a cancel message', { messageType: 'Cancel' }, 'CON'],
  ])(
    'leaves out a watch that the weather service still lists but that %s',
    async (_what, changes, action) => {
      const watch = structuredClone(byKey('TO.A.0734'));
      Object.assign(watch.properties, changes);
      watch.properties.parameters.VTEC = [`/O.${action}.KTSA.TO.A.0734.000000T0000Z-261223T0800Z/`];
      await expect(load(rogers, [watch, byKey('TO.W.0085')])).resolves.toEqual(['TO.W.0085']);
    },
  );

  it('keeps an alert whose code says that it goes on, or that it ends at its end time', async () => {
    for (const action of ['NEW', 'CON', 'EXT', 'EXA', 'EXB', 'EXP', 'COR', 'ROU']) {
      const watch = structuredClone(byKey('TO.A.0734'));
      watch.properties.urgency = 'Expected';
      watch.properties.parameters.VTEC = [`/O.${action}.KTSA.TO.A.0734.000000T0000Z-261223T0800Z/`];
      await expect(load(rogers, [watch])).resolves.toEqual(['TO.A.0734']);
    }
    // One without any code, as a few of them are.
    const bare = structuredClone(byKey('TO.A.0734'));
    delete bare.properties.parameters.VTEC;
    expect(alertsFor(rogers, { features: [bare] }).alerts).toHaveLength(1);
  });

  // The weather service sends one message per code: none of 5,675 messages read
  // in December 2026 had two. Should one ever come, a warning that stands is not lost.
  it('keeps a message with two codes unless both say that the alert is over', () => {
    const upgrade = structuredClone(byKey('TO.W.0085'));
    upgrade.properties.parameters.VTEC = [
      '/O.UPG.KTSA.SV.W.0437.000000T0000Z-261223T0545Z/',
      '/O.NEW.KTSA.TO.W.0085.261223T0505Z-261223T0545Z/',
    ];
    // It counts as a message about the warning that goes on, in whichever order
    // the codes come, and does not take the place of another alert's message.
    const keys = (features) => alertsFor(rogers, { features }).alerts.map(({ key }) => key);
    expect(keys([upgrade])).toEqual(['KTSA.TO.W.0085']);
    upgrade.properties.parameters.VTEC.reverse();
    expect(keys([upgrade, byKey('SV.W.0437')])).toEqual(['KTSA.TO.W.0085', 'KTSA.SV.W.0437']);
    // With an earlier message about the same warning it is one entry, and the later of the two shows.
    Object.assign(upgrade.properties, { id: 'the-upgrade', sent: '2026-12-22T23:06:00-06:00' });
    const earlier = structuredClone(byKey('TO.W.0085'));
    earlier.properties.sent = '2026-12-22T23:05:00-06:00';
    for (const features of [
      [upgrade, earlier],
      [earlier, upgrade],
    ]) {
      expect(alertsFor(rogers, { features }).alerts.map(({ id }) => id)).toEqual(['the-upgrade']);
    }
    upgrade.properties.parameters.VTEC = [
      '/O.UPG.KTSA.SV.W.0437.000000T0000Z-261223T0545Z/',
      '/O.CAN.KTSA.TO.W.0085.000000T0000Z-261223T0545Z/',
    ];
    expect(alertsFor(rogers, { features: [upgrade] }).alerts).toHaveLength(0);
    // A code that is not a list, as an older answer of the service may have it.
    upgrade.properties.parameters.VTEC = '/O.CAN.KTSA.TO.W.0085.000000T0000Z-261223T0545Z/';
    expect(alertsFor(rogers, { features: [upgrade] }).alerts).toHaveLength(0);
    upgrade.properties.parameters.VTEC = '/O.CON.KTSA.TO.W.0085.000000T0000Z-261223T0545Z/';
    expect(alertsFor(rogers, { features: [upgrade] }).alerts).toHaveLength(1);
  });

  it('does not sound for a watch that has been replaced', () => {
    const replaced = structuredClone(byKey('TO.A.0734'));
    replaced.properties.urgency = 'Past';
    const announce = createWatcher();
    expect(announce(alertsFor(rogers, { features: [replaced] }).alerts)).toEqual([]);
    // The same watch while it stands is worth a tone.
    expect(announce(alertsFor(rogers, { features: [byKey('TO.A.0734')] }).alerts)).toHaveLength(1);
  });

  it('leaves out drills and tests of the alert system, which come down the same line', async () => {
    const drill = structuredClone(byKey('TO.W.0084'));
    drill.properties.status = 'Exercise';
    const test = structuredClone(byKey('TO.W.0085'));
    test.properties.status = 'Test';
    // A message that does not say what it is counts as real: better one too many.
    const unmarked = structuredClone(byKey('SV.W.0438'));
    delete unmarked.properties.status;
    await expect(load(rogers, [drill, test, unmarked, byKey('TO.A.0734')])).resolves.toEqual([
      'SV.W.0438',
      'TO.A.0734',
    ]);
  });

  it('waits half a minute for a slow weather service before it gives up', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_url, { signal }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const failed = vi.fn();
    loadAlerts().catch(failed);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'timeout' }));
  });

  it('never reads a broken answer as "no alerts"', async () => {
    stubNetwork([['alerts/active', { title: 'maintenance' }]]);
    await expect(loadAlerts()).rejects.toThrow();
  });
});

describe('where an alert comes from', () => {
  it.each([
    [['TORTSA'], 'Tornado Warning', 'cwa=tsa&wwa=tornado+warning'],
    ['SVRLZK', 'Severe Thunderstorm Warning', 'cwa=lzk&wwa=severe+thunderstorm+warning'],
    [[' FFWSGF '], 'Flash Flood Warning', 'cwa=sgf&wwa=flash+flood+warning'],
  ])('finds the weather service’s own page from the code %j', (code, event, query) => {
    expect(officialLink({ AWIPSidentifier: code }, event)).toBe(`${ALERT_TEXT}?${query}`);
  });

  it.each([
    undefined,
    {},
    { AWIPSidentifier: [] },
    { AWIPSidentifier: ['TOR'] },
    { AWIPSidentifier: ['tortsa'] },
    { AWIPSidentifier: ['TORTSA2'] },
  ])('leads to the forecast office when the code is %j', (parameters) => {
    expect(officialLink(parameters, 'Tornado Warning')).toBe(HOME_OFFICE_PAGE);
    // An alert from elsewhere on the map is not Tulsa's, so it gets the front page.
    expect(officialLink(parameters, 'Tornado Warning', NWS_PAGE)).toBe(NWS_PAGE);
  });

  it('never builds an address from an alert without a name', () => {
    expect(officialLink({ AWIPSidentifier: ['TORTSA'] }, undefined)).toBe(HOME_OFFICE_PAGE);
  });

  it('reads the office and the time a message went out', () => {
    const properties = {
      senderName: 'NWS Tulsa OK',
      sent: '2026-12-22T22:52:00-06:00',
      event: 'Tornado Warning',
      parameters: { AWIPSidentifier: ['TORTSA'] },
    };
    expect(sourceOf(properties)).toEqual({
      office: 'NWS Tulsa OK',
      sent: Date.parse('2026-12-23T04:52:00Z'),
      link: `${ALERT_TEXT}?cwa=tsa&wwa=tornado+warning`,
    });
    expect(sourceOf({ sent: 'soon' })).toEqual({
      office: null,
      sent: null,
      link: HOME_OFFICE_PAGE,
    });
    expect(sourceOf(undefined, NWS_PAGE)).toEqual({ office: null, sent: null, link: NWS_PAGE });
  });

  it('says what it knows, and nothing rather than half a line', () => {
    const sent = STORM_NIGHT - 16 * 60_000;
    expect(issuedBy({ office: null, sent: null })).toBeNull();
    expect(issuedBy({ office: 'NWS Tulsa OK', sent: null }).textContent).toBe('NWS Tulsa OK');
    expect(issuedBy({ office: null, sent }).textContent).toBe('Issued 10:52 PM CST');
    const both = issuedBy({ office: 'NWS Tulsa OK', sent });
    expect(both.textContent).toBe('NWS Tulsa OK · Issued 10:52 PM CST');
    // An office's name is English, whatever language the page is in.
    expect(both.querySelector('span').lang).toBe('en');
    setLanguage('es');
    expect(issuedBy({ office: 'NWS Tulsa OK', sent }).textContent).toMatch(
      /^NWS Tulsa OK · Emitida: 10:52\sp\.\s?m\.\sCST$/,
    );
  });
});

describe('createWatcher', () => {
  const read = (feature, city = rogers) => readAlert(feature, city);

  it('announces a warning once, and again only if it gets worse', () => {
    const news = createWatcher();
    const warning = byKey('TO.W.0085');
    expect(news([read(warning)])).toHaveLength(1);
    expect(news([read(warning)])).toHaveLength(0);

    const confirmed = structuredClone(warning);
    confirmed.properties.id += '.update';
    confirmed.properties.parameters.tornadoDetection = ['OBSERVED'];
    expect(news([read(confirmed)])).toHaveLength(1);
    expect(news([read(confirmed)])).toHaveLength(0);
  });

  it('stays quiet about other places and lesser alerts', () => {
    const news = createWatcher();
    const advisory = structuredClone(byKey('TO.A.0734'));
    advisory.properties.severity = 'Moderate';
    expect(news([read(byKey('SV.W.0437')), read(advisory)])).toHaveLength(0);
    expect(news([read(byKey('TO.W.0085'), springdale)])).toHaveLength(0);
  });
});

describe('the list on the page', () => {
  const draw = async (city, features = saved.features) => {
    stubNetwork([['alerts/active', { features }]]);
    const data = alertsFor(city, await loadAlerts());
    renderAlerts(data, options);
    return data;
  };

  it('separates this city from the rest and says what was seen', async () => {
    await draw(rogers);
    const groups = [...list().querySelectorAll('.alert-group')].map((node) => node.textContent);
    expect(groups).toEqual(['Rogers area', 'Elsewhere in Northwest Arkansas']);
    const [first] = list().querySelectorAll('.alert-card');
    expect(first.querySelector('.alert-event').textContent).toBe('Tornado Warning');
    expect(first.querySelector('.alert-time').textContent).toBe('Until 11:15 PM CST');
    expect(first.querySelector('.alert-facts').textContent).toBe('Rotation seen on radar');
    expect(document.querySelector('#alertCount').textContent).toBe('5');
  });

  it('says which office issued an alert and when, and links to its text on weather.gov', async () => {
    const warning = structuredClone(byKey('TO.W.0085'));
    Object.assign(warning.properties, {
      senderName: 'NWS Tulsa OK',
      sent: '2026-12-23T04:52:00Z',
    });
    warning.properties.parameters.AWIPSidentifier = ['TORTSA'];
    await draw(rogers, [warning, byKey('SV.W.0438')]);
    const [first, second] = list().querySelectorAll('.alert-card');
    expect(first.querySelector('.alert-issued').textContent).toBe(
      'NWS Tulsa OK · Issued 10:52 PM CST',
    );
    const link = first.querySelector('a');
    expect(link.href).toBe(`${ALERT_TEXT}?cwa=tsa&wwa=tornado+warning`);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.textContent).toBe('Full alert on weather.gov (opens in a new tab)');

    // An alert that names no office still leads to the one for these counties.
    expect(second.querySelector('.alert-issued')).toBeNull();
    expect(second.querySelector('a').href).toBe(HOME_OFFICE_PAGE);
  });

  it('names its source and the time the list was true, in amber once that is a while ago', async () => {
    const source = () => document.querySelector('#alertsSource');
    const data = await draw(rogers);
    expect(source().textContent).toBe('Source: National Weather Service');
    renderAlerts({ ...data, loadedAt: STORM_NIGHT }, options);
    expect(source().textContent).toBe('National Weather Service, as of 11:08 PM CST');
    expect(source().classList.contains('is-old')).toBe(false);

    renderAlertsError(new Error('offline'), { ...data, loadedAt: STORM_NIGHT - 600_000 }, options);
    expect(source().textContent).toBe('National Weather Service, as of 10:58 PM CST');
    expect(source().classList.contains('is-old')).toBe(true);
  });

  it('names the time zone once where an alert has a start and an end', async () => {
    const later = structuredClone(byKey('TO.A.0734'));
    later.properties.onset = new Date(STORM_NIGHT + 30 * 60_000).toISOString();
    later.properties.ends = new Date(STORM_NIGHT + 45 * 60_000).toISOString();
    await draw(rogers, [later]);
    expect(list().querySelector('.alert-time').textContent).toBe('From 11:38 PM to 11:53 PM CST');
  });

  it('shows feed text as text, never as markup', async () => {
    const feature = structuredClone(byKey('TO.W.0085'));
    feature.properties.description = '<img src=x onerror=alert(1)>';
    await draw(rogers, [feature]);
    expect(list().querySelector('img')).toBeNull();
    expect(list().textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('gives the official English name next to the Spanish one', async () => {
    setLanguage('es');
    await draw(rogers);
    const [first] = list().querySelectorAll('.alert-card');
    expect(first.querySelector('.alert-event').textContent).toBe('Aviso de Tornado');
    expect(first.querySelector('.alert-official').textContent).toBe('Tornado Warning');
    expect(first.querySelector('.alert-official').lang).toBe('en');
  });

  it('keeps an alert open when the list is drawn again', async () => {
    const { alerts, ...data } = await draw(rogers);
    Element.prototype.scrollIntoView ??= vi.fn();
    expect(openAlert(alerts[1].id, alerts)).toBe(true);
    renderAlerts({ ...data, alerts: alerts.slice(1) }, options);
    const open = [...list().querySelectorAll('details[open]')];
    expect(open.map((node) => node.closest('article').dataset.alert)).toEqual([alerts[1].key]);
    expect(openAlert('something else', alerts)).toBe(false);
  });

  it('says so when there are none', () => {
    renderAlerts({ alerts: [], city: springdale, savedAt: null }, options);
    expect(list().textContent).toMatch(/^No National Weather Service alerts/);
  });

  it('never lets an old empty list look like an all-clear', () => {
    const last = { alerts: [], city: springdale, loadedAt: STORM_NIGHT - 600_000 };
    renderAlertsError(new Error('offline'), last, options);
    expect(list().textContent).toBe(
      'Alerts could not be updated. There were none at 10:58 PM CST, but that may have changed.',
    );
    renderAlertsError(new Error('offline'), null, options);
    expect(list().textContent).toContain('does not mean there are none');
  });

  it('keeps an old list up, without the alerts that have ended since', async () => {
    const data = await draw(rogers);
    vi.setSystemTime(STORM_NIGHT + 10 * 60_000);
    renderAlertsError(new Error('offline'), { ...data, loadedAt: STORM_NIGHT }, options);
    expect(list().querySelectorAll('.alert-card')).toHaveLength(3);
    expect(list().textContent).toContain('This list is from 11:08 PM CST.');
  });
});
