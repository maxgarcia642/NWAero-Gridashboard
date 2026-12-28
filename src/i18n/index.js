/**
 * NWAero — internationalisation (gap G-14).
 *
 * Not boilerplate. Springdale, the city whose ASOS v1 hardcoded, is
 * 42.1% Hispanic or Latino — its largest population group. An
 * English-only public-safety dashboard for that city has a documented
 * equity problem, not a hypothetical one.
 *
 * No framework: this is a flat dictionary, a data-i18n sweep and named
 * placeholders, which is a few dozen lines against i18next's 40 KB.
 */

import { CONFIG } from '../core/config.js';
import { readJSON, writeJSON } from '../core/util.js';
import en from './en.js';
import es from './es.js';

const CATALOGS = { en, es };
const LOCALES = { en: 'en-US', es: 'es-US' };
let current = 'en';

export function detectLanguage() {
  const saved = readJSON(CONFIG.STORAGE_KEYS.lang, null);
  if (saved && Object.hasOwn(CATALOGS, saved)) return saved;
  const preferred = navigator.languages ?? [navigator.language ?? 'en'];
  for (const tag of preferred) {
    const base = String(tag).split('-')[0].toLowerCase();
    if (Object.hasOwn(CATALOGS, base)) return base;
  }
  return 'en';
}

export function setLanguage(lang) {
  current = Object.hasOwn(CATALOGS, lang) ? lang : 'en';
  writeJSON(CONFIG.STORAGE_KEYS.lang, current);
  document.documentElement.lang = current;
  applyTranslations();
  return current;
}

export function getLanguage() {
  return current;
}

/** The locale for Intl formatters: times and dates follow the chosen language. */
export function getLocale() {
  return LOCALES[current];
}

/** True when the catalogue has a text for this key in any language. */
export function has(key) {
  return Object.hasOwn(CATALOGS.en, key);
}

/** Looks up a text and fills in its {placeholders}. */
export function t(key, params) {
  const text = CATALOGS[current][key] ?? CATALOGS.en[key] ?? key;
  if (!params) return text;
  const filled = text.replace(/\{(\w+)\}/g, (whole, name) => String(params[name] ?? whole));
  // A Spanish time brings its own period, as in "2:57 a.m.", and one is enough.
  return filled.replace(/\.\.$/, '.');
}

export function applyTranslations(root = document) {
  for (const node of root.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of root.querySelectorAll('[data-i18n-label]')) {
    node.setAttribute('aria-label', t(node.dataset.i18nLabel));
  }
  for (const node of root.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle);
  }
}
