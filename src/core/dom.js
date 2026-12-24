/**
 * NWAero — safe DOM construction.
 *
 * v1 built every table row by string-concatenating feed values into
 * innerHTML, including into a title="${desc}" attribute. Any upstream
 * value containing a quote broke the markup; any value containing a tag
 * executed. These helpers build nodes, so text is text by construction
 * and no escaping discipline has to be remembered at each call site.
 */

import { ago, clockTimeAndDay, reason } from '../i18n/format.js';
import { t } from '../i18n/index.js';

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }

  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';

export function svg(tag, attributes = {}, children = []) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Sets text that depends on data. From then on it is no longer a fixed, translated label. */
export function setText(selector, value) {
  const node = $(selector);
  if (node) {
    delete node.dataset.i18n;
    node.textContent = value;
  }
  return node;
}

export function replaceChildren(selector, ...nodes) {
  const node = $(selector);
  if (node) node.replaceChildren(...nodes);
  return node;
}

/**
 * Icon helper. Icons come from this site's own /icons.svg, so they still show
 * when an outside server is down. Decorative glyphs stay hidden from assistive tech.
 */
export function icon(name) {
  return svg('svg', { class: 'icon', 'aria-hidden': 'true' }, [
    svg('use', { href: `/icons.svg#${name}` }),
  ]);
}

/**
 * A link that leaves the site. It opens in a new tab, and says so to people
 * who cannot see the arrow.
 */
export function outsideLink(href, text, { arrow = false, ...props } = {}) {
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer', ...props }, [
    text,
    arrow && icon('box-arrow-up-right'),
    el('span', { class: 'visually-hidden', text: ` ${t('link.newTab')}` }),
  ]);
}

/** Swaps the picture in a button or heading that is already on the page. */
export function setIcon(root, name) {
  $('.icon use', root)?.setAttribute('href', `/icons.svg#${name}`);
}

/** A panel's message for "nothing here" or "this failed". */
export function emptyState(iconName, text, isError = false) {
  return el('div', { class: `empty-state${isError ? ' error' : ''}` }, [
    icon(iconName),
    el('p', { text }),
  ]);
}

/**
 * "National Weather Service, as of 2:53 PM CST": who says so, and since when.
 * A number without both is a hazard during severe weather.
 */
export function sourceText(source, time) {
  return time
    ? t('source.asOf', { source, time: clockTimeAndDay(time) })
    : `${t('source.label')}: ${source}`;
}

/** Writes that line into a panel. It turns amber once the value is older than it should be. */
export function renderSource(selector, source, time, isOld = false) {
  const node = $(selector);
  if (!node) return;
  node.textContent = sourceText(source, time);
  node.classList.toggle('is-old', Boolean(time) && isOld);
}

const STATES = ['idle', 'loading', 'ok', 'estimate', 'stale', 'error', 'off'];

function explain(state, detail) {
  if (state === 'error' && detail?.error) {
    return t('status.retry', {
      reason: reason(detail.error),
      seconds: Math.round((detail.retryInMs ?? 0) / 1000),
    });
  }
  if (state === 'stale' && detail?.savedAt) return t('status.saved', { age: ago(detail.savedAt) });
  return '';
}

/**
 * Feed status pill. Every panel shows whether its data is live, loading,
 * stale or failed. v1 showed a single hardcoded "LIVE" badge that was
 * literally static markup — it read LIVE while every proxied feed was
 * failing, which is worse than showing nothing.
 *
 * Returns the longer explanation, or '' when there is nothing to explain.
 */
export function renderStatus(node, state, detail) {
  const known = STATES.includes(state) ? state : 'idle';
  const more = explain(known, detail);
  if (node) {
    node.className = `feed-status status-${known}`;
    node.dataset.i18n = `status.${known}`;
    node.textContent = t(`status.${known}`);
    node.title = more;
  }
  return more;
}
