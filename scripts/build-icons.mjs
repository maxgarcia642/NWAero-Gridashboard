/**
 * Collects the Bootstrap Icons this site uses into one small file, public/icons.svg.
 * The full icon font is over 100 KB and used to come from another company's server.
 *
 * To add an icon, put its name in the list and run:
 *   node scripts/build-icons.mjs
 */

import { readFile, writeFile } from 'node:fs/promises';

const NAMES = [
  'airplane',
  'arrow-clockwise',
  'box-arrow-up-right',
  'broadcast',
  'broadcast-pin',
  'car-front-fill',
  'cloud',
  'cloud-lightning-rain',
  'cloud-lightning-rain-fill',
  'cloud-sun',
  'exclamation-octagon-fill',
  'exclamation-triangle',
  'geo-alt',
  'globe-americas',
  'graph-up',
  'hurricane',
  'image',
  'info-circle',
  'layout-split',
  'lightning-charge',
  'lightning-charge-fill',
  'mortarboard-fill',
  'pause-fill',
  'play-fill',
  'shield-check',
  'signpost-2',
  'snow',
  'thermometer-half',
  'tornado',
  'volume-mute-fill',
  'volume-up-fill',
  'water',
  'wind',
];

const SOURCE = new URL('../node_modules/bootstrap-icons/', import.meta.url);
const OUT = new URL('../public/icons.svg', import.meta.url);

const { version } = JSON.parse(await readFile(new URL('package.json', SOURCE), 'utf8'));
const symbols = await Promise.all(
  NAMES.map(async (name) => {
    const svg = await readFile(new URL(`icons/${name}.svg`, SOURCE), 'utf8');
    const [, viewBox] = /viewBox="([^"]+)"/.exec(svg);
    const body = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
    return `<symbol id="${name}" viewBox="${viewBox}">${body.replace(/\s*\n\s*/g, '')}</symbol>`;
  }),
);

await writeFile(
  OUT,
  [
    '<svg xmlns="http://www.w3.org/2000/svg">',
    `<!-- Bootstrap Icons ${version}, Copyright (c) 2019-2024 The Bootstrap Authors. MIT licence: https://github.com/twbs/icons/blob/main/LICENSE -->`,
    ...symbols,
    '</svg>',
    '',
  ].join('\n'),
);
console.log(`${NAMES.length} icons written`);
