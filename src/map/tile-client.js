/**
 * The page's side of the tile worker: one request in, one picture out.
 */

export function createTileClient() {
  const waiting = new Map();
  let worker = null;
  let next = 1;

  const start = () => {
    if (worker) return worker;
    worker = new Worker(new URL('./tile-worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      const job = waiting.get(data.id);
      if (!job) {
        data.bitmap?.close();
        return;
      }
      waiting.delete(data.id);
      if (data.bitmap) job.resolve(data.bitmap);
      else job.reject(new Error(data.error));
    });
    worker.addEventListener('error', (event) => {
      for (const job of waiting.values())
        job.reject(new Error(event.message || 'Image worker failed'));
      waiting.clear();
      worker?.terminate();
      worker = null;
    });
    return worker;
  };

  return {
    /** Whether this browser can unpack the image files at all. */
    supported: typeof Worker === 'function' && typeof DecompressionStream === 'function',

    /** @returns {Promise<ImageBitmap>} */
    draw(tile, sources, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const id = next;
      next += 1;
      const target = start();
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        signal?.addEventListener(
          'abort',
          () => {
            if (!waiting.delete(id)) return;
            target.postMessage({ id, cancel: true });
            reject(signal.reason);
          },
          { once: true },
        );
        target.postMessage({ id, tile, sources });
      });
    },
  };
}
