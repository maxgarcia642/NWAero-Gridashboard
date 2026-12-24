/**
 * Redraws satellite and aerial images as map tiles.
 *
 * The files are stored in UTM metres and the map draws in Web Mercator, so each
 * tile has to be resampled. The exact position is worked out on a coarse grid
 * across the tile and interpolated in between, which stays within a small
 * fraction of a pixel and is far cheaper than projecting every pixel.
 */

import { metresPerPixel, tileToLonLat, toUtm15 } from './geo.js';

const CELLS = 16;

/**
 * The coarsest zoom level that still looks sharp. Letting the image be slightly
 * coarser than the screen saves a factor of four in download at each step.
 */
export function pickLevel(levels, target, slack = 1.35) {
  let best = levels[0];
  for (const level of levels) {
    if (level.resolution <= target * slack) best = level;
  }
  return best;
}

/** UTM position of every node of the coarse grid laid over a tile. */
function gridPositions(z, x, y) {
  const nodes = [];
  for (let row = 0; row <= CELLS; row += 1) {
    for (let col = 0; col <= CELLS; col += 1) {
      const { lon, lat } = tileToLonLat(x + col / CELLS, y + row / CELLS, z);
      nodes.push(toUtm15(lon, lat));
    }
  }
  return nodes;
}

/** Copies the needed blocks into one contiguous window of the image. */
async function readWindow(cog, level, box, loadBlock) {
  const [x0, y0, x1, y1] = box;
  const width = x1 - x0;
  const { bands } = cog;
  const data = new Uint8Array(width * (y1 - y0) * bands);
  const jobs = [];
  for (let row = Math.floor(y0 / level.blockHeight); row * level.blockHeight < y1; row += 1) {
    for (let col = Math.floor(x0 / level.blockWidth); col * level.blockWidth < x1; col += 1) {
      jobs.push(
        loadBlock(cog, level, col, row).then((block) => {
          if (!block) return;
          const left = col * level.blockWidth;
          const top = row * level.blockHeight;
          const from = Math.max(x0, left);
          const to = Math.min(x1, left + level.blockWidth);
          for (let py = Math.max(y0, top); py < Math.min(y1, top + level.blockHeight); py += 1) {
            const source = ((py - top) * level.blockWidth + from - left) * bands;
            data.set(
              block.subarray(source, source + (to - from) * bands),
              ((py - y0) * width + from - x0) * bands,
            );
          }
        }),
      );
    }
  }
  await Promise.all(jobs);
  return data;
}

/**
 * Draws one image into a tile, filling only pixels that are still empty, so
 * several scenes of the same pass can be laid side by side.
 *
 * @param {Uint8ClampedArray} out RGBA pixels of the tile
 * @param {{z:number,x:number,y:number,size:number}} tile
 * @param {{clip?: number[], nodata?: boolean}} options clip is [x0,y0,x1,y1] in tile
 *   pixels; nodata treats pure black as "not photographed", as Sentinel-2 files do
 * @returns {Promise<boolean>} whether the image touched the tile at all
 */
export async function drawImage(out, tile, cog, loadBlock, { clip, nodata = false } = {}) {
  const { z, x, y, size } = tile;
  const [left, top, right, bottom] = clip ?? [0, 0, size, size];
  if (left >= right || top >= bottom) return false;

  const centre = tileToLonLat(x + 0.5, y + 0.5, z);
  const target = (metresPerPixel(z, centre.lat) * 256) / size;
  const level = pickLevel(cog.levels, target);

  // Positions in image pixels, shifted half a pixel so whole numbers are pixel centres.
  const px = [];
  const py = [];
  for (const node of gridPositions(z, x, y)) {
    px.push((node.e - cog.originE) / level.resolution - 0.5);
    py.push((cog.originN - node.n) / level.resolution - 0.5);
  }
  const step = size / CELLS;
  const row0 = Math.floor(top / step);
  const row1 = Math.ceil(bottom / step);
  const col0 = Math.floor(left / step);
  const col1 = Math.ceil(right / step);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let row = row0; row <= row1; row += 1) {
    for (let col = col0; col <= col1; col += 1) {
      const i = row * (CELLS + 1) + col;
      minX = Math.min(minX, px[i]);
      maxX = Math.max(maxX, px[i]);
      minY = Math.min(minY, py[i]);
      maxY = Math.max(maxY, py[i]);
    }
  }
  const box = [
    Math.max(0, Math.floor(minX)),
    Math.max(0, Math.floor(minY)),
    Math.min(level.width, Math.ceil(maxX) + 2),
    Math.min(level.height, Math.ceil(maxY) + 2),
  ];
  if (box[0] >= box[2] || box[1] >= box[3]) return false;

  const source = await readWindow(cog, level, box, loadBlock);
  const { bands } = cog;
  const stride = box[2] - box[0];
  const lastX = level.width - 1;
  const lastY = level.height - 1;

  for (let j = top; j < bottom; j += 1) {
    const gy = (j + 0.5) / step;
    const row = Math.min(CELLS - 1, Math.floor(gy));
    const fy = gy - row;
    for (let i = left; i < right; i += 1) {
      const at = (j * size + i) * 4;
      if (out[at + 3]) continue;
      const gx = (i + 0.5) / step;
      const col = Math.min(CELLS - 1, Math.floor(gx));
      const fx = gx - col;
      const a = row * (CELLS + 1) + col;
      const c = a + CELLS + 1;
      const sx =
        (px[a] * (1 - fx) + px[a + 1] * fx) * (1 - fy) + (px[c] * (1 - fx) + px[c + 1] * fx) * fy;
      const sy =
        (py[a] * (1 - fx) + py[a + 1] * fx) * (1 - fy) + (py[c] * (1 - fx) + py[c + 1] * fx) * fy;
      if (sx < -0.5 || sy < -0.5 || sx > lastX + 0.5 || sy > lastY + 0.5) continue;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      for (let k = 0; k < 4; k += 1) {
        const dx = k & 1;
        const dy = k >> 1;
        const w = (dx ? sx - x0 : 1 - sx + x0) * (dy ? sy - y0 : 1 - sy + y0);
        if (w <= 0) continue;
        const cx = Math.min(lastX, Math.max(0, x0 + dx));
        const cy = Math.min(lastY, Math.max(0, y0 + dy));
        const p = ((cy - box[1]) * stride + cx - box[0]) * bands;
        if (nodata && !source[p] && !source[p + 1] && !source[p + 2]) continue;
        r += source[p] * w;
        g += source[p + 1] * w;
        b += source[p + 2] * w;
        weight += w;
      }
      // Less than half covered: leave it for a neighbouring scene, or for the map below.
      if (weight < 0.5) continue;
      out[at] = r / weight;
      out[at + 1] = g / weight;
      out[at + 2] = b / weight;
      out[at + 3] = 255;
    }
  }
  return true;
}
