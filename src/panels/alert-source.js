/**
 * Who issued an alert, when, and where the weather service shows its full
 * text. The alert list and the map both use this, so every alert on this site
 * names its source in the same way.
 */

import { el, outsideLink } from '../core/dom.js';
import { clockTimeAndDay } from '../i18n/format.js';
import { t } from '../i18n/index.js';

/** The forecast office for our own four counties, for an alert that names none. */
export const HOME_OFFICE_PAGE = 'https://www.weather.gov/tsa/';
/** For an alert from somewhere else on the map that names no office. */
export const NWS_PAGE = 'https://www.weather.gov/';
/** Lists the full text of every alert of one kind that an office has out. */
const ALERT_TEXT = 'https://forecast.weather.gov/wwamap/wwatxtget.php';

const first = (list) => (Array.isArray(list) ? list[0] : list) ?? null;

/**
 * Drills, exercises and tests of the alert system come down the same line as
 * real alerts. Only real ones are shown, in the list and on the map alike. A
 * message that does not say what it is counts as real: better one too many.
 */
export const isReal = ({ properties }) => (properties?.status ?? 'Actual') === 'Actual';

/**
 * The weather service keeps a message on its list of active alerts after it has
 * cancelled the alert, or replaced it with a more serious one. The message still
 * carries the old end time, so by its times alone it would pass for an alert in
 * force. Three things give it away: its urgency is "Past", its code says "CAN"
 * (cancelled) or "UPG" (upgraded) where an alert in force says "NEW" or "CON",
 * or it is a "Cancel" message. One of the three is enough.
 *
 * On December 24, 2026 this was 28 of the 948 messages on the national list.
 *
 * A message carries one code. When a watch becomes a warning, the service sends
 * the "UPG" for the watch and the "NEW" for the warning as two messages: none of
 * 5,675 read in December 2026 had two codes. Should one ever come with two, it
 * is left out only if both say so. Better one alert too many.
 */
export function isWithdrawn({ properties }) {
  if (properties?.urgency === 'Past' || properties?.messageType === 'Cancel') return true;
  const codes = codesOf(properties?.parameters);
  return codes.length > 0 && codes.every(saysOver);
}

/** The codes of a message, as a list. "/O.CAN.KTSA.TO.W.0098.000000T0000Z-261223T0545Z/" */
const codesOf = (parameters) => [parameters?.VTEC ?? []].flat().map(String);

/** Whether a code says that its alert has been cancelled or replaced. */
const saysOver = (code) => /^\/[A-Z]\.(?:CAN|UPG)\./.test(code);

/**
 * The code of the alert that a message is about, or null for a message without
 * one. Of two codes it is the one for the alert that goes on.
 */
export function codeOf(parameters) {
  const codes = codesOf(parameters);
  return codes.find((code) => !saysOver(code)) ?? codes[0] ?? null;
}

/**
 * Where the weather service shows the full text. "TORTSA" is a tornado warning
 * from the Tulsa office, and its page lists every tornado warning Tulsa has out.
 *
 * @param {string} fallback the page for an alert that does not name its office
 */
export function officialLink(parameters, event, fallback = HOME_OFFICE_PAGE) {
  const code = String(first(parameters?.AWIPSidentifier) ?? '').trim();
  const office = /^[A-Z]{3}([A-Z]{3})$/.exec(code)?.[1];
  if (!office || !event) return fallback;
  const query = new URLSearchParams({ cwa: office.toLowerCase(), wwa: event.toLowerCase() });
  return `${ALERT_TEXT}?${query}`;
}

/**
 * What an alert says about where it comes from.
 * @returns {{ office: string | null, sent: number | null, link: string }}
 */
export function sourceOf(properties, fallback = HOME_OFFICE_PAGE) {
  const sent = Date.parse(properties?.sent ?? '');
  return {
    // "NWS Tulsa OK", and when this message went out.
    office: properties?.senderName ?? null,
    sent: Number.isFinite(sent) ? sent : null,
    link: officialLink(properties?.parameters, properties?.event, fallback),
  };
}

/** "NWS Tulsa OK · Issued 10:52 PM CST". An office's name is English and stays so. */
export function issuedBy({ office, sent }) {
  const when = sent ? t('alerts.issued', { time: clockTimeAndDay(sent) }) : null;
  if (!office && !when) return null;
  return el('p', { class: 'alert-issued' }, [
    office && el('span', { lang: 'en', text: office }),
    office && when && ' · ',
    when,
  ]);
}

/** The link to the weather service's own page for this alert. */
export function officialText(link, props = {}) {
  return outsideLink(link, t('alerts.official'), { arrow: true, ...props });
}
