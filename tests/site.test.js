/**
 * Tests for the parts of the site that are plain files: the privacy note, the
 * icons, the picture for link previews and what search engines are told.
 * Nothing here runs in the page, so nothing else would notice when one of them
 * goes missing or stops telling the truth.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { headersFor, readHeaderRules } from '../scripts/netlify-local.js';
import { CONFIG } from '../src/core/config.js';
import { projectFile } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const read = (html) => new DOMParser().parseFromString(html, 'text/html');
const page = read(projectFile('index.html'));
const note = read(projectFile('privacy.html'));
/** A file as the site serves it, by its address on the site. */
const served = (address) => resolve(root, 'public', address.replace(/^\//, ''));
const all = (within, selector) => [...within.querySelectorAll(selector)];

/** Width and height as a PNG file states them in its first block. */
function pngSize(data) {
  expect(data.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
}

/** Width and height from the block of a JPEG file that describes its picture. */
function jpegSize(data) {
  expect([data[0], data[1]]).toEqual([0xff, 0xd8]);
  for (let at = 2; at < data.length; at += 2 + data.readUInt16BE(at + 2)) {
    const kind = data[at + 1];
    const describesPicture = kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind);
    if (describesPicture) return `${data.readUInt16BE(at + 7)}x${data.readUInt16BE(at + 5)}`;
  }
  return null;
}

describe('the privacy note', () => {
  const english = note.querySelector('section#en');
  const spanish = note.querySelector('section#es');
  const policy = headersFor(readHeaderRules(projectFile('netlify.toml')), '/')[
    'Content-Security-Policy'
  ];
  /** Every other site the page is allowed to talk to. */
  const reachable = [...new Set(policy.match(/https:\/\/[\w.-]+/g))].map((host) => host.slice(8));
  const named = (section) => all(section, 'code').map((node) => node.textContent);

  it('is written in both languages, each marked as what it is', () => {
    expect(english.lang).toBe('en');
    expect(spanish.lang).toBe('es');
    // The same things are said in both: heading for heading and point for point.
    for (const part of ['h1', 'h2', 'li', 'p', 'code']) {
      expect(all(spanish, part)).toHaveLength(all(english, part).length);
    }
    expect(all(english, 'h2').length).toBeGreaterThanOrEqual(5);
    expect(note.querySelector('a[href="#en"]').hreflang).toBe('en');
    expect(note.querySelector('a[href="#es"]').hreflang).toBe('es');
  });

  it('runs no script and brings in nothing from another site', () => {
    expect(all(note, 'script, style, iframe, img, object, embed, form, [style]')).toEqual([]);
    for (const link of all(note, 'link[href]')) {
      expect(link.getAttribute('href')).toMatch(/^\.?\//);
    }
    expect(all(note, 'meta[http-equiv]')).toEqual([]);
  });

  it('names every other site the page may talk to, and no site it may not', () => {
    expect(reachable.length).toBeGreaterThan(8);
    for (const section of [english, spanish]) {
      const hosts = named(section).filter((text) => !text.startsWith('nwaero.'));
      expect([...hosts].sort()).toEqual([...reachable].sort());
    }
  });

  it('names what the page keeps in the browser, by the names the code uses', () => {
    const kept = Object.values(CONFIG.STORAGE_KEYS).sort();
    for (const section of [english, spanish]) {
      expect(
        named(section)
          .filter((text) => text.startsWith('nwaero.'))
          .sort(),
      ).toEqual(kept);
    }
  });

  it('says when it was last changed, and where to ask', () => {
    for (const section of [english, spanish]) {
      expect(section.querySelector('.plain-date').textContent).toMatch(/2026/);
      const ask = section.querySelector('a[href^="https://github.com/"]');
      expect(ask.getAttribute('href')).toMatch(/\/issues$/);
    }
  });

  it('is built as a page of its own, and the dashboard and the note lead to each other', () => {
    expect(projectFile('vite.config.js')).toMatch(/privacy: 'privacy\.html'/);
    const link = page.querySelector('footer a[data-i18n="footer.privacy"]');
    expect(link.getAttribute('href')).toBe('/privacy.html');
    // It stays in the same tab: it is part of this site.
    expect(link.hasAttribute('target')).toBe(false);
    expect(note.querySelector('.plain-nav a[href="/"]')).not.toBeNull();
  });
});

describe('links that leave the site', () => {
  it.each([
    ['the dashboard', page],
    ['the privacy note', note],
  ])('open a new tab from %s, and tell the other site nothing about this one', (_name, doc) => {
    const outside = all(doc, 'a[href^="http"]');
    expect(outside.length).toBeGreaterThan(0);
    for (const link of outside) {
      expect(link.target, link.href).toBe('_blank');
      expect(link.rel.split(' ').sort(), link.href).toEqual(['noopener', 'noreferrer']);
    }
  });

  it('give a way to report a problem, and the notices for the code this site builds on', () => {
    const report = page.querySelector('footer a[data-i18n="footer.report"]');
    expect(report.getAttribute('href')).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+\/issues$/);
    const notices = page.querySelector('footer a[data-i18n="footer.notices"]');
    expect(notices.getAttribute('href')).toBe('/licenses.txt');
    // The build writes that file from the licences of what it bundles.
    expect(projectFile('vite.config.js')).toMatch(/license: \{ fileName: 'licenses\.txt' \}/);
  });
});

describe('traffic', () => {
  /** Every text file that reaches a visitor or runs on the server. */
  function shippedFiles() {
    const text = /\.(js|json|css|html|svg|txt|webmanifest)$/;
    const within = (folder) =>
      readdirSync(resolve(root, folder), { recursive: true })
        .filter((name) => text.test(name))
        .map((name) => `${folder}/${name}`);
    return [
      'index.html',
      'privacy.html',
      'netlify.toml',
      ...['src', 'assets', 'public', 'netlify'].flatMap(within),
    ];
  }

  it('is a link to the home page of IDrive Arkansas, and nothing else of theirs', () => {
    // The department's terms rule out copying its feed and linking to a camera.
    const files = shippedFiles();
    expect(files.length).toBeGreaterThan(40);
    const named = files.flatMap(
      (name) => projectFile(name).match(/idrivearkansas\.com[^\s"'<>)]*/gi) ?? [],
    );
    expect(named).toEqual(['idrivearkansas.com/']);
    const link = page.querySelector('#trafficPanel a');
    expect(link.getAttribute('href')).toBe('https://www.idrivearkansas.com/');
    expect(page.querySelector('#trafficPanel .panel-footnote').textContent).toContain(
      'provided courtesy of the Arkansas Department of Transportation',
    );
  });
});

describe('what phones, chat apps and search engines get', () => {
  const manifest = JSON.parse(projectFile('public/manifest.webmanifest'));
  const meta = (name) => page.querySelector(`meta[property="${name}"]`)?.content;

  it('has every icon the manifest names, in the size it names', () => {
    const pictures = manifest.icons.filter(({ type }) => type === 'image/png');
    for (const { src, sizes } of pictures) {
      expect(pngSize(readFileSync(served(src))), src).toBe(sizes);
    }
    for (const { src } of manifest.icons) expect(existsSync(served(src)), src).toBe(true);
    // What Android asks for before it offers to install the page.
    expect(pictures.map(({ sizes }) => sizes)).toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    );
    expect(manifest.icons.some(({ purpose }) => purpose === 'maskable')).toBe(true);
  });

  it('has an icon for the iPhone home screen', () => {
    const icon = page.querySelector('link[rel="apple-touch-icon"]').getAttribute('href');
    expect(pngSize(readFileSync(served(icon)))).toBe('180x180');
  });

  it('has a picture for link previews, of the size the page says it is', () => {
    const picture = new URL(meta('og:image'));
    // Chat apps want a full address, and it has to be on this site.
    expect(picture.origin).toBe(new URL(meta('og:url')).origin);
    expect(picture.protocol).toBe('https:');
    expect(jpegSize(readFileSync(served(picture.pathname)))).toBe(
      `${meta('og:image:width')}x${meta('og:image:height')}`,
    );
    expect(meta('og:image:width')).toBe('1200');
    for (const name of ['og:title', 'og:description', 'og:image:alt', 'og:site_name']) {
      expect(meta(name), name).toBeTruthy();
    }
    expect(page.querySelector('meta[name="twitter:card"]').content).toBe('summary_large_image');
  });

  it('lets search engines in, but keeps them out of the functions', () => {
    const lines = projectFile('public/robots.txt')
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#'));
    expect(lines).toEqual(['User-agent: *', 'Allow: /', 'Disallow: /api/']);
  });
});
