/**
 * Cuts map tiles out of large image files, away from the page's own thread so
 * the map stays smooth while blocks are unpacked and redrawn.
 */

import { openCog, readBlock } from './cog.js';
import { SharedCache } from './shared-cache.js';
import { drawImage } from './warp.js';

const files = new SharedCache(Number.POSITIVE_INFINITY);
// Decoded blocks. About a screenful at two zoom levels; phones get by on less.
const blocks = new SharedCache((navigator.deviceMemory ?? 4) >= 4 ? 96e6 : 48e6);
const running = new Map();

async function draw({ tile, sources }, signal) {
  const pixels = new Uint8ClampedArray(tile.size * tile.size * 4);
  const loadBlock = (cog, level, col, row) =>
    blocks.get(
      `${cog.url}|${level.width}|${col}|${row}`,
      (inner) => readBlock(cog, level, col, row, inner),
      signal,
    );
  const opened = await Promise.all(
    sources.map(({ url }) => files.get(url, (inner) => openCog(url, inner), signal)),
  );
  // In order, not in parallel: a later scene fills only what earlier ones left empty.
  for (const [i, cog] of opened.entries()) {
    await drawImage(pixels, tile, cog, loadBlock, sources[i]);
    signal.throwIfAborted();
  }
  return createImageBitmap(new ImageData(pixels, tile.size, tile.size));
}

self.addEventListener('message', async ({ data }) => {
  const { id, cancel } = data;
  if (cancel) {
    running.get(id)?.abort();
    return;
  }
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const bitmap = await draw(data, controller.signal);
    self.postMessage({ id, bitmap }, [bitmap]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  } finally {
    running.delete(id);
  }
});
