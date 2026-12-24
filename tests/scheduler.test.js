/**
 * Tests for the feed scheduler and for how requests report old copies.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { fetchWithMeta, Scheduler } from '../src/core/net.js';

const MINUTE = 60_000;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

function watch(run, options) {
  const states = [];
  const scheduler = new Scheduler().register('feed', {
    interval: MINUTE,
    run,
    onState: (state, detail) => states.push({ state, detail }),
    ...options,
  });
  return { scheduler, states, names: () => states.map(({ state }) => state) };
}

describe('Scheduler', () => {
  it('runs at once and then again after every interval', async () => {
    const run = vi.fn(async () => ({}));
    const { scheduler, names } = watch(run);
    scheduler.start();
    await settle();
    expect(names()).toEqual(['loading', 'ok']);

    // The countdown on screen comes from here, so it has to match the real next run.
    expect(scheduler.secondsUntil('feed')).toBe(60);
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('ignores a slow answer that a newer run has replaced', async () => {
    // This is a change of city while the old city is still loading.
    const finish = [];
    const run = vi.fn(() => new Promise((resolve) => finish.push(resolve)));
    const { scheduler, names } = watch(run);
    scheduler.start();
    scheduler.refresh('feed');
    expect(run.mock.calls[0][0].aborted).toBe(true);
    expect(run.mock.calls[1][0].aborted).toBe(false);

    finish[1]({});
    await settle();
    finish[0]({});
    await settle();
    expect(names()).toEqual(['loading', 'loading', 'ok']);
  });

  it('waits longer after each failure, and starts over once it works', async () => {
    const run = vi.fn().mockRejectedValue(new Error('down'));
    const { scheduler, states } = watch(run);
    vi.spyOn(Math, 'random').mockReturnValue(1);
    scheduler.start();
    await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(60_000);
    const waits = states.filter(({ state }) => state === 'error').map((s) => s.detail.retryInMs);
    expect(waits).toEqual([30_000, 60_000, 120_000]);

    run.mockResolvedValue({});
    scheduler.retryFailed();
    await settle();
    expect(scheduler.status('feed')).toMatchObject({ state: 'ok', attempt: 0 });
    Math.random.mockRestore();
  });

  it('never waits longer than the limit, however often it fails', async () => {
    const { scheduler, states } = watch(vi.fn().mockRejectedValue(new Error('down')));
    scheduler.start();
    for (let i = 0; i < 12; i += 1) await vi.advanceTimersByTimeAsync(CONFIG.MAX_BACKOFF_MS);
    const waits = states.filter(({ state }) => state === 'error').map((s) => s.detail.retryInMs);
    expect(waits.length).toBeGreaterThan(8);
    expect(Math.max(...waits)).toBeLessThanOrEqual(CONFIG.MAX_BACKOFF_MS);
  });

  it('leaves working feeds alone when the network comes back', async () => {
    const run = vi.fn(async () => ({}));
    const { scheduler } = watch(run);
    scheduler.start();
    await settle();
    scheduler.retryFailed();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shows a saved copy as old and tries for a fresh one before the next interval', async () => {
    const run = vi.fn(async () => ({ savedAt: 123 }));
    const { scheduler, states } = watch(run, { interval: 10 * MINUTE });
    scheduler.start();
    await settle();
    expect(states.at(-1)).toEqual({ state: 'stale', detail: { savedAt: 123 } });
    expect(scheduler.secondsUntil('feed')).toBeLessThanOrEqual(30);
  });

  it('shows an answer that is itself out of date as old', async () => {
    const { scheduler, names } = watch(async () => ({ stale: true }));
    scheduler.start();
    await settle();
    expect(names().at(-1)).toBe('stale');
  });

  it('pauses while the tab is hidden and catches up when it is back', async () => {
    const run = vi.fn(async () => ({}));
    const { scheduler } = watch(run);
    scheduler.start();
    await settle();
    scheduler.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.setHidden(false);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not start a request over that is still on its way when the tab comes back', async () => {
    const run = vi.fn(async () => ({}));
    const { scheduler } = watch(run);
    scheduler.start();
    await settle();
    // The second run is slow, and the reader looks away and back while it is out.
    run.mockImplementation(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.setHidden(true);
    scheduler.setHidden(false);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0].aborted).toBe(false);
  });

  it('keeps asking for alerts while the tab is hidden', async () => {
    // v2 paused every feed, so a warning issued while you were in another tab made no sound.
    const run = vi.fn(async () => ({}));
    const { scheduler } = watch(run, { background: true });
    scheduler.setHidden(true);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(run).toHaveBeenCalledTimes(6);
  });
});

describe('fetchWithMeta', () => {
  it('tells a saved copy from a fresh answer', async () => {
    const headers = { 'X-NWAero-Saved': '1700000000000' };
    vi.stubGlobal('fetch', async () => Response.json({ n: 1 }, { headers }));
    await expect(fetchWithMeta('https://example.test/x')).resolves.toEqual({
      data: { n: 1 },
      savedAt: 1_700_000_000_000,
    });
    vi.stubGlobal('fetch', async () => Response.json({ n: 1 }));
    await expect(fetchWithMeta('https://example.test/x')).resolves.toMatchObject({ savedAt: null });
  });

  it('does not call it a failure when the page itself no longer wants the answer', async () => {
    vi.stubGlobal('fetch', (_url, { signal }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const controller = new AbortController();
    const request = fetchWithMeta('https://example.test/x', { signal: controller.signal });
    const reason = new Error('Another city was picked');
    controller.abort(reason);
    await expect(request).rejects.toBe(reason);
  });

  it('names the kind of failure, so the page can explain it in any language', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 502 }));
    await expect(fetchWithMeta('https://example.test/x')).rejects.toMatchObject({ kind: 'http' });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchWithMeta('https://example.test/x')).rejects.toMatchObject({
      kind: 'network',
    });
  });
});
