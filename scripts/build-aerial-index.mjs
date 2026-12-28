/**
 * Builds src/map/data/aerial-index.json: which USDA NAIP aerial photo covers
 * which part of Northwest Arkansas, for every year that has been flown.
 *
 * The app needs only file names, photo dates and the name each photo has in the
 * catalogue. Those never change once a year is published, so they are listed
 * here once instead of being looked up by every visitor. Run it again when a
 * new NAIP year comes out:
 *
 *   node scripts/build-aerial-index.mjs
 */

import { mkdir, writeFile } from 'node:fs/promises';

const SEARCH = 'https://planetarycomputer.microsoft.com/api/stac/v1/search';
const FOLDER = 'https://naipeuwest.blob.core.windows.net/naip/v002/ar/';
const OUTPUT = new URL('../src/map/data/aerial-index.json', import.meta.url);

/** Benton and Washington counties, plus the western edge of Carroll and Madison. */
const BBOX = [-94.62, 35.7, -93.55, 36.52];
const NAME =
  /^(\d{4})\/([^/]+)\/\d{5}\/m_(\d{7})_(ne|nw|se|sw)_15_([0-9a-z]+)_(\d{8}(?:_\d{8})?)\.tif$/;

async function searchPage(body) {
  const response = await fetch(SEARCH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'aerial-index-builder' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Search failed: HTTP ${response.status}`);
  return response.json();
}

async function listYear(year) {
  const files = [];
  let body = {
    collections: ['naip'],
    bbox: BBOX,
    datetime: `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z`,
    limit: 250,
  };
  while (body) {
    const page = await searchPage(body);
    for (const item of page.features) {
      const href = item.assets?.image?.href ?? '';
      // Photos along the state line are filed under Missouri and Oklahoma too.
      if (href.startsWith(FOLDER))
        files.push({ id: item.id, path: href.slice(FOLDER.length), gsd: item.properties.gsd });
    }
    const next = page.links?.find((link) => link.rel === 'next');
    body = next?.body ? { ...body, ...next.body } : null;
  }
  return files;
}

const thisYear = new Date().getUTCFullYear();
const candidates = Array.from({ length: thisYear - 2009 }, (_, i) => 2010 + i);
const listed = await Promise.all(candidates.map(async (year) => [year, await listYear(year)]));

const years = {};
for (const [year, files] of listed) {
  if (!files.length) continue;
  const groups = {};
  let folder = null;
  let res = null;
  let shortNames = null;
  for (const { id, path } of files) {
    const match = NAME.exec(path);
    if (!match) throw new Error(`Unexpected file name: ${path}`);
    const [, , dir, quad, quarter, size, fileDates] = match;
    folder ??= dir;
    res ??= size;
    if (dir !== folder || size !== res) throw new Error(`Mixed folders in ${year}: ${path}`);
    // The tile service knows a photo by its name in the catalogue. In some years
    // that name has two dates, the flight and the day the file was made, while
    // the file is named by the first alone. Photos are listed under the dates of
    // the catalogue, and the year is marked when its files go by the short name.
    const name = `ar_m_${quad}_${quarter}_15_${size}_`;
    const dates = id.startsWith(name) ? id.slice(name.length) : '';
    if (!/^\d{8}(?:_\d{8})?$/.test(dates) || !dates.startsWith(fileDates))
      throw new Error(`Unexpected name in the catalogue: ${id} for ${path}`);
    const short = dates !== fileDates;
    shortNames ??= short;
    if (short !== shortNames) throw new Error(`Mixed names in ${year}: ${id} for ${path}`);
    groups[dates] ??= [];
    groups[dates].push(`${quad}${quarter}`);
  }
  for (const dates of Object.keys(groups))
    groups[dates] = [...new Set(groups[dates])].sort().join(' ');
  years[year] = {
    folder,
    res,
    gsd: files[0].gsd,
    ...(shortNames ? { shortNames: true } : {}),
    files: groups,
  };
  console.log(
    `${year}: ${files.length} photos at ${files[0].gsd} m, ${Object.keys(groups).length} file dates`,
  );
}

await mkdir(new URL('.', OUTPUT), { recursive: true });
await writeFile(
  OUTPUT,
  `${JSON.stringify({ base: FOLDER, built: new Date().toISOString().slice(0, 10), years })}\n`,
);
console.log(`Wrote ${OUTPUT.pathname}`);
