/**
 * A cache that several map tiles can wait on at once.
 *
 * Neighbouring tiles often need the same block of the same image file. They
 * share one download here, and that download is cancelled only when every tile
 * waiting for it has gone off screen.
 */
export class SharedCache {
  #entries = new Map();
  #bytes = 0;
  #maxBytes;

  constructor(maxBytes) {
    this.#maxBytes = maxBytes;
  }

  get size() {
    return this.#entries.size;
  }

  get bytes() {
    return this.#bytes;
  }

  /** @param {(signal: AbortSignal) => Promise<unknown>} load */
  get(key, load, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let entry = this.#entries.get(key);
    if (entry) {
      // Re-insert, so the Map's order runs from least to most recently used.
      this.#entries.delete(key);
      this.#entries.set(key, entry);
    } else {
      entry = this.#start(key, load);
    }
    if (entry.settled) return entry.promise;
    if (!signal) {
      entry.pinned = true;
      return entry.promise;
    }

    entry.waiting += 1;
    return new Promise((resolve, reject) => {
      const leave = () => {
        entry.waiting -= 1;
        if (!entry.waiting && !entry.pinned && !entry.settled) {
          if (this.#entries.get(key) === entry) this.#entries.delete(key);
          entry.controller.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener('abort', leave, { once: true });
      entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }

  #start(key, load) {
    const controller = new AbortController();
    const entry = { controller, waiting: 0, pinned: false, settled: false, bytes: 0 };
    entry.promise = load(controller.signal).then(
      (value) => {
        entry.settled = true;
        // Everyone who waited may have left, and the entry with them. Its bytes
        // would then be counted and never taken off again.
        if (this.#entries.get(key) !== entry) return value;
        entry.bytes = value?.byteLength ?? 0;
        this.#bytes += entry.bytes;
        this.#trim();
        return value;
      },
      (error) => {
        // A failure is not remembered: the next tile that needs it tries again.
        if (this.#entries.get(key) === entry) this.#entries.delete(key);
        throw error;
      },
    );
    this.#entries.set(key, entry);
    return entry;
  }

  #trim() {
    for (const [key, entry] of this.#entries) {
      if (this.#bytes <= this.#maxBytes) return;
      if (!entry.settled || !entry.bytes) continue;
      this.#entries.delete(key);
      this.#bytes -= entry.bytes;
    }
  }
}
