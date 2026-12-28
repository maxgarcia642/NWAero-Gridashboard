/**
 * Times, dates, lengths and failures in the reader's language. Always Central
 * time, because every place on this dashboard is in it, and every clock time
 * says so ("CST" or "CDT") for readers who are somewhere else.
 */

import { degreesToCompass } from '../core/util.js';
import { getLanguage, getLocale, t } from './index.js';

const cache = new Map();

function formatter(options) {
  const key = getLocale() + JSON.stringify(options);
  if (!cache.has(key)) {
    cache.set(
      key,
      new Intl.DateTimeFormat(getLocale(), { timeZone: 'America/Chicago', ...options }),
    );
  }
  return cache.get(key);
}

const BARE = { hour: 'numeric', minute: '2-digit' };
const CLOCK = { ...BARE, timeZoneName: 'short' };

/** "11:35 PM CST" */
export function clockTime(time) {
  return formatter(CLOCK).format(time);
}

/** "11:35 PM", for the first of two times in a line whose last one names the zone. */
export function clockTimeBare(time) {
  return formatter(BARE).format(time);
}

/** "11:35:08 PM CST" */
export function clockWithSeconds(time) {
  return formatter({ ...CLOCK, second: '2-digit' }).format(time);
}

/** "Dec 16, 2026" */
export function calendarDay(time) {
  return formatter({ dateStyle: 'medium' }).format(time);
}

/** "Wed 11 PM", for the hours along a chart, where there is no room for the zone. */
export function weekdayHour(time) {
  return formatter({ weekday: 'short', hour: 'numeric' }).format(time);
}

/** "Wed 11 PM CST", for an hour that stands on its own. */
export function weekdayHourZone(time) {
  return formatter({ weekday: 'short', hour: 'numeric', timeZoneName: 'short' }).format(time);
}

/**
 * "11:35 PM CST" today, "Wed, 11:35 PM CST" on any other day. Without the zone
 * for the first of two times in one line.
 */
export function clockTimeAndDay(time, now = Date.now(), { zone = true } = {}) {
  const clock = zone ? CLOCK : BARE;
  const day = formatter({ dateStyle: 'short' });
  if (day.format(time) === day.format(now)) return formatter(clock).format(time);
  return formatter({ ...clock, weekday: 'short' }).format(time);
}

/** "5 min ago", "3 h ago" */
export function ago(time, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  if (minutes < 1) return t('time.now');
  if (minutes < 60) return t('time.minutes', { n: minutes });
  if (minutes < 60 * 24) return t('time.hours', { n: Math.round(minutes / 60) });
  return t('time.days', { n: Math.round(minutes / (60 * 24)) });
}

/** "WSW", or "OSO" in Spanish, where west is oeste. */
export function compass(degrees) {
  const point = degreesToCompass(degrees);
  return getLanguage() === 'es' ? point.replaceAll('W', 'O') : point;
}

/** The size of the smallest thing a picture shows. */
export function detail(metres) {
  const feet = Math.max(1, Math.round(metres * 3.28084));
  return feet === 1 ? t('unit.foot') : t('unit.feet', { n: feet });
}

/** Why a source failed, for people rather than programmers. */
export function reason(error) {
  if (error?.status) return t('error.http', { status: error.status });
  return t(error?.kind === 'timeout' ? 'error.timeout' : 'error.network');
}
