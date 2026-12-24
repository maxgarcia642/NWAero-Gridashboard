/**
 * Tests for the two languages, and for the texts and icons the page refers to.
 */

import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../src/i18n/en.js';
import es from '../src/i18n/es.js';
import {
  ago,
  calendarDay,
  clockTime,
  clockTimeAndDay,
  clockTimeBare,
  clockWithSeconds,
  compass,
  detail,
  reason,
  weekdayHour,
  weekdayHourZone,
} from '../src/i18n/format.js';
import { applyTranslations, setLanguage, t } from '../src/i18n/index.js';
import { eventName, isTranslated } from '../src/panels/alert-names.js';
import { skyInSpanish } from '../src/panels/sky-words.js';
import { openPage, projectFile } from './helpers.js';

afterEach(() => setLanguage('en'));

const source = readdirSync(resolve(import.meta.dirname, '../src'), { recursive: true })
  .filter((name) => name.endsWith('.js') && !/i18n.(en|es)\.js$/.test(name))
  .map((name) => projectFile(`src/${name}`))
  .join('\n');
const page = projectFile('index.html');
const placeholders = (text) => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort();

describe('the two catalogues', () => {
  it('have the same texts', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
  });

  it.each(Object.keys(en))('%s takes the same values in both languages', (key) => {
    expect(en[key].trim()).not.toBe('');
    expect(es[key].trim()).not.toBe('');
    expect(placeholders(es[key])).toEqual(placeholders(en[key]));
  });

  it('hold every text the code asks for, and nothing that is no longer used', () => {
    const families = [...new Set(Object.keys(en).map((key) => key.split('.')[0]))].join('|');
    const literal = new RegExp(`['"]((?:${families})\\.[\\w.]+)['"]`, 'g');
    const used = [...`${source}${page}`.matchAll(literal)].map(([, key]) => key);
    // Built names such as t(`severity.${level}`) are covered by how they begin.
    const starts = [...source.matchAll(/`((?:\w+\.)+)\$\{/g)].map(([, start]) => start);

    // A page address such as 'map.css' looks like a text name but is not one.
    expect(used.filter((key) => !(key in en) && !/\.(css|js|json)$/.test(key))).toEqual([]);
    expect(
      Object.keys(en).filter((key) => {
        return !used.includes(key) && !starts.some((start) => key.startsWith(start));
      }),
    ).toEqual([]);
  });
});

describe('the page', () => {
  it('starts out with the same English that the catalogue holds', () => {
    // Otherwise the words jump when the script takes over.
    openPage();
    for (const node of document.querySelectorAll('[data-i18n]')) {
      expect(node.textContent).toBe(en[node.dataset.i18n]);
    }
    for (const node of document.querySelectorAll('[data-i18n-label]')) {
      expect(node.getAttribute('aria-label')).toBe(en[node.dataset.i18nLabel]);
    }
    for (const node of document.querySelectorAll('[data-i18n-title]')) {
      expect(en).toHaveProperty([node.dataset.i18nTitle]);
    }
    expect(page).toContain(`<title>${en['app.title']} — ${en['app.tagline']}</title>`);
  });

  it('changes language in place', () => {
    openPage();
    setLanguage('es');
    applyTranslations();
    expect(document.documentElement.lang).toBe('es');
    expect(document.querySelector('#alertsHeading').textContent.trim()).toBe('Alertas del tiempo');
    expect(document.querySelector('#refreshAll').getAttribute('aria-label')).toBe(
      'Actualizar todo',
    );
  });

  it('has every icon it refers to', () => {
    const drawn = [...projectFile('public/icons.svg').matchAll(/<symbol[^>]* id="([\w-]+)"/g)];
    const names = drawn.map(([, name]) => name);
    const wanted = [
      ...page.matchAll(/icons\.svg#([\w-]+)/g),
      ...source.matchAll(/\b(?:icon|emptyState)\(\s*'([\w-]+)'/g),
    ].map(([, name]) => name);
    expect(wanted.length).toBeGreaterThan(20);
    expect(wanted.filter((name) => !names.includes(name))).toEqual([]);
    expect(names.filter((name) => !`${page}${source}`.includes(name))).toEqual([]);
  });
});

describe('t()', () => {
  it('fills in values and leaves unknown names visible', () => {
    expect(t('time.minutes', { n: 5 })).toBe('5 min ago');
    expect(t('time.minutes', {})).toBe('{n} min ago');
    expect(t('no.such.text')).toBe('no.such.text');
  });
});

describe('times', () => {
  const night = Date.parse('2026-12-23T05:08:00Z');

  it('are always Central, wherever the reader is, and say so', () => {
    expect(clockTime(night)).toBe('11:08 PM CST');
    expect(clockWithSeconds(night)).toBe('11:08:00 PM CST');
    expect(calendarDay(night)).toBe('Dec 22, 2026');
    // In summer the zone has another name, and a reader elsewhere needs to know which.
    expect(clockTime(Date.parse('2026-07-04T17:30:00Z'))).toBe('12:30 PM CDT');
  });

  it('name the day when it is not today', () => {
    expect(clockTimeAndDay(night, night)).toBe('11:08 PM CST');
    expect(clockTimeAndDay(night, night + 3_600_000)).toBe('Tue, 11:08 PM CST');
  });

  it('name the zone once where two times share a line, and not along a chart', () => {
    expect(clockTimeBare(night)).toBe('11:08 PM');
    expect(clockTimeAndDay(night, night, { zone: false })).toBe('11:08 PM');
    expect(clockTimeAndDay(night, night + 3_600_000, { zone: false })).toBe('Tue 11:08 PM');
    expect(weekdayHour(night)).toBe('Tue 11 PM');
    expect(weekdayHourZone(night)).toBe('Tue, 11 PM CST');
  });

  it('say how long ago something was', () => {
    const past = (minutes) => ago(night - minutes * 60_000, night);
    expect([0, 5, 90, 60 * 50].map(past)).toEqual(['just now', '5 min ago', '2 h ago', '2 d ago']);
    setLanguage('es');
    expect(past(5)).toBe('hace 5 min');
  });

  it('end a Spanish sentence with one period, not two', () => {
    const sentence = (time = clockTime(night)) => t('alerts.failedOld', { time });
    expect(sentence()).toBe('Alerts could not be updated. This list is from 11:08 PM CST.');
    setLanguage('es');
    // With the zone last, the time brings no period of its own. Without it, it still does.
    expect(sentence()).toMatch(/m\.\sCST\.$/);
    expect(clockTimeBare(night)).toMatch(/m\.$/);
    expect(sentence(clockTimeBare(night))).toMatch(/m\.$/);
    expect(sentence(clockTimeBare(night))).not.toMatch(/\.\.$/);
  });
});

describe('words that depend on the data', () => {
  it('use oeste for west in Spanish', () => {
    expect(compass(247.5)).toBe('WSW');
    setLanguage('es');
    expect(compass(247.5)).toBe('OSO');
  });

  it('give the size of the smallest visible thing', () => {
    expect([0.3, 0.6, 10].map(detail)).toEqual(['1 foot', '2 feet', '33 feet']);
  });

  it('explain a failure without showing the raw error', () => {
    expect(reason({ status: 503 })).toBe('The source answered with error 503.');
    expect(reason({ kind: 'timeout' })).toBe('The source took too long to answer.');
    expect(reason(new Error('ECONNRESET'))).toBe('The source could not be reached.');
  });

  it('translate the sky, but only if every part of it is known', () => {
    expect(skyInSpanish('Light Rain and Fog/Mist')).toBe('Lluvia ligera y niebla o neblina');
    expect(skyInSpanish('Light Rain and Volcanic Ash')).toBeNull();
  });

  it('translate alert names, and keep an unknown one in English', () => {
    expect(eventName('Tornado Warning')).toBe('Tornado Warning');
    setLanguage('es');
    expect(eventName('Tornado Warning')).toBe('Aviso de Tornado');
    expect(eventName('Tornado Watch')).toBe('Vigilancia de Tornado');
    expect(eventName('Tsunami Warning')).toBe('Tsunami Warning');
    expect(isTranslated('Tsunami Warning')).toBe(false);
    // A name that every object happens to have is still only a name.
    expect(eventName('constructor')).toBe('constructor');
    expect(isTranslated('toString')).toBe(false);
  });
});
