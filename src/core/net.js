/**
 * NWAero — network layer.
 *
 * v1 called bare fetch() with no timeout, no abort, no retry and no
 * backoff, on a 30-second interval, against a third-party origin. This
 * replaces all of that.
 */

import { CONFIG } from './config.js';

/**
 * v1 set { 'User-Agent': 'NWA Grid Dashboard' } on a browser fetch.
 * User-Agent is a forbidden header name: the browser silently drops it,
 * so the header never reached NWS. It was dead code that read as if it
 * satisfied the NWS API's identification guidance. It does not, and no
 * browser-side code can: the weather service sees the visitor's own browser.
 * The Netlify functions do name this site to the sources they ask, because a
 * server may set the header (netlify/shared/source.js).
 */
const JSON_HEADERS = { Accept: 'application/geo+json, application/json;q=0.9' };

export class FetchError extends Error {
  constructor(message, { status = null, kind = 'network', code = null, cause = null } = {}) {
    super(message);
    this.name = 'FetchError';
    this.status = status;
    /** 'timeout', 'http' or 'network', so the page can say what happened in any language. */
    this.kind = kind;
    /** The reason this site's own functions give with an error, such as 'unconfigured'. */
    this.code = code;
    this.cause = cause;
  }
}

/**
 * A signal that fires when time is up, or as soon as the given one does.
 * AbortSignal.any() would do, but phones from before 2024 do not have it.
 */
export function timeLimit(ms, signal) {
  if (signal?.aborted) return signal;
  const controller = new AbortController();
  const pass = () => {
    clearTimeout(timer);
    controller.abort(signal.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', pass);
    controller.abort(new DOMException('Timed out', 'TimeoutError'));
  }, ms);
  signal?.addEventListener('abort', pass, { once: true });
  return controller.signal;
}

/** When the service worker stored this answer, or null for one straight from the source. */
export const savedTime = (response) => Number(response.headers?.get('X-NWAero-Saved')) || null;

/**
 * Fetches JSON and says whether it is a saved copy: "savedAt" is null for a
 * fresh answer, or the time the service worker stored it.
 */
export async function fetchWithMeta(url, { timeout = CONFIG.FETCH_TIMEOUT_MS, signal } = {}) {
  const limit = timeLimit(timeout, signal);
  try {
    const response = await fetch(url, {
      headers: JSON_HEADERS,
      signal: limit,
      credentials: 'omit',
      redirect: 'follow',
    });
    if (!response.ok) {
      const { pathname } = new URL(url, location.origin);
      // The functions say why they failed. Other sources send whatever they like.
      const body = await Promise.resolve()
        .then(() => response.json())
        .catch(() => null);
      throw new FetchError(`HTTP ${response.status} from ${pathname}`, {
        status: response.status,
        kind: 'http',
        code: typeof body?.error === 'string' ? body.error : null,
      });
    }
    return { data: await response.json(), savedAt: savedTime(response) };
  } catch (error) {
    if (error instanceof FetchError) throw error;
    // Called off on purpose, for example by a change of city. Not a failure.
    if (signal?.aborted) throw signal.reason;
    if (limit.aborted) {
      throw new FetchError('Request timed out', { kind: 'timeout', cause: error });
    }
    throw new FetchError(error?.message ?? 'Network request failed', { cause: error });
  }
}

export async function fetchJSON(url, options) {
  return (await fetchWithMeta(url, options)).data;
}

/**
 * Exponential backoff with full jitter, capped. Jitter matters: without
 * it, every open tab retries in lockstep and the failing upstream gets a
 * synchronised thundering herd exactly when it is least able to serve one.
 */
export function backoffDelay(attempt, base) {
  const exponential = Math.min(base * 2 ** attempt, CONFIG.MAX_BACKOFF_MS);
  return Math.round(exponential * (0.5 + Math.random() * 0.5));
}

const FIRST_RETRY = 30_000;
const LONGEST_WAIT = 5 * 60_000;

/**
 * How long to wait before asking a source again that is asked on a fixed
 * round, as the map does. One that failed is tried again after half a minute,
 * and then each time after twice as long, up to five minutes. A source in
 * trouble is not helped by every open page asking it once a minute.
 *
 * @param {number} every the usual wait, in milliseconds
 * @param {number} failures how often it has failed in a row
 */
export const waitFor = (every, failures) =>
  failures ? Math.min(FIRST_RETRY * 2 ** (failures - 1), LONGEST_WAIT) : every;

/**
 * A single scheduler for every feed.
 *
 * v1 ran four independent setInterval timers plus a decorative countdown
 * that reset to 300 but never actually triggered a refresh, so the number
 * on screen drifted out of sync with the real refresh within minutes.
 * Here the countdown is derived from the scheduler, so it cannot lie.
 *
 * A feed's run(signal) may return { stale: true } when it got an answer that
 * is out of date, plus savedAt when that answer is a copy from when the
 * network last worked.
 */
export class Scheduler {
  #tasks = new Map();
  #hidden = false;

  /** Feeds marked "background" keep running while the tab is out of sight. */
  register(name, { interval, run, onState, background = false }) {
    this.#tasks.set(name, {
      interval,
      run,
      onState,
      background,
      attempt: 0,
      timer: null,
      nextRun: 0,
      lastOk: null,
      state: 'idle',
      detail: undefined,
      controller: null,
    });
    return this;
  }

  #setState(task, state, detail) {
    task.state = state;
    task.detail = detail;
    task.onState?.(state, detail);
  }

  async #execute(name) {
    const task = this.#tasks.get(name);
    if (!task) return;
    clearTimeout(task.timer);
    // Only the newest run of a feed may touch the page. Without this, a slow
    // answer for the old city could arrive last and overwrite the new one.
    task.controller?.abort();
    const controller = new AbortController();
    task.controller = controller;

    this.#setState(task, 'loading');
    try {
      const result = await task.run(controller.signal);
      if (controller.signal.aborted) return;
      if (result?.savedAt) {
        task.attempt += 1;
        this.#setState(task, 'stale', { savedAt: result.savedAt });
        this.#arm(name, this.#retryDelay(task));
        return;
      }
      task.attempt = 0;
      if (result?.stale) {
        this.#setState(task, 'stale');
      } else {
        task.lastOk = new Date();
        this.#setState(task, 'ok', task.lastOk);
      }
      this.#arm(name, task.interval);
    } catch (error) {
      if (controller.signal.aborted) return;
      task.attempt += 1;
      const retryInMs = this.#retryDelay(task);
      this.#setState(task, 'error', { error, retryInMs, attempt: task.attempt });
      this.#arm(name, retryInMs);
    }
  }

  #retryDelay(task) {
    return backoffDelay(task.attempt, Math.min(task.interval, 15_000));
  }

  #arm(name, delay) {
    const task = this.#tasks.get(name);
    clearTimeout(task.timer);
    task.nextRun = Date.now() + delay;
    if (this.#hidden && !task.background) return;
    task.timer = setTimeout(() => this.#execute(name), delay);
  }

  start() {
    for (const name of this.#tasks.keys()) this.#execute(name);
    return this;
  }

  /** Force one task (or all) to run now, resetting its backoff. */
  refresh(name) {
    for (const key of name ? [name] : this.#tasks.keys()) {
      const task = this.#tasks.get(key);
      if (!task) continue;
      task.attempt = 0;
      this.#execute(key);
    }
  }

  secondsUntil(name) {
    const task = this.#tasks.get(name);
    if (!task?.nextRun) return null;
    return Math.max(0, Math.round((task.nextRun - Date.now()) / 1000));
  }

  status(name) {
    const task = this.#tasks.get(name);
    if (!task) return null;
    const { state, detail, lastOk, attempt } = task;
    return { state, detail, lastOk, attempt };
  }

  /**
   * Out of sight, only background feeds keep running. Back in view, feeds that
   * came due in the meantime run at once and the rest pick up where they were.
   */
  setHidden(hidden) {
    this.#hidden = hidden;
    for (const [name, task] of this.#tasks) {
      if (task.background || !task.nextRun) continue;
      clearTimeout(task.timer);
      if (hidden) continue;
      const left = task.nextRun - Date.now();
      if (left > 0) this.#arm(name, left);
      // A run under way has no new deadline yet. Starting over would throw
      // away an answer that is already on its way.
      else if (task.state !== 'loading') this.#execute(name);
    }
  }

  bindVisibility() {
    const update = () => this.setHidden(document.hidden);
    document.addEventListener('visibilitychange', update);
    update();
    return this;
  }

  /** Called when the network is back: whatever failed is tried again right away. */
  retryFailed() {
    for (const [name, task] of this.#tasks) {
      if (task.attempt > 0) this.refresh(name);
    }
  }
}
