/**
 * Tests for the network layer: timeouts, error shaping, and backoff.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { backoffDelay, FetchError, fetchJSON, waitFor } from '../src/core/net.js';

afterEach(() => vi.restoreAllMocks());

describe('fetchJSON', () => {
  it('returns parsed JSON on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ hello: 'world' }),
      }),
    );
    await expect(fetchJSON('https://example.test/x')).resolves.toEqual({ hello: 'world' });
  });

  it('throws a typed FetchError carrying the status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    // v1 threw a bare Error and rendered e.message straight into innerHTML.
    await expect(fetchJSON('https://example.test/x')).rejects.toBeInstanceOf(FetchError);
    await expect(fetchJSON('https://example.test/x')).rejects.toMatchObject({ status: 503 });
  });

  it('passes on the reason that one of this site’s own functions gives', async () => {
    const body = { error: 'unconfigured', message: 'A_KEY is not set for this site' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body, { status: 503 })),
    );
    await expect(fetchJSON('/api/grid')).rejects.toMatchObject({
      status: 503,
      kind: 'http',
      code: 'unconfigured',
    });
  });

  it.each([
    ['a page of markup', () => new Response('<html>Bad gateway</html>', { status: 502 })],
    ['an error that is not a word', () => Response.json({ error: { code: 500 } }, { status: 500 })],
    ['an empty answer', () => new Response(null, { status: 500 })],
  ])('reads no reason into %s', async (_what, reply) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply()),
    );
    await expect(fetchJSON('https://example.test/x')).rejects.toMatchObject({
      kind: 'http',
      code: null,
    });
  });

  it('aborts on timeout rather than hanging forever', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ),
    );
    // v1 had no timeout at all, so a hung socket stacked up on every tick.
    await expect(fetchJSON('https://example.test/slow', { timeout: 20 })).rejects.toThrow(
      /timed out/i,
    );
  });

  it('wraps a network failure without leaking the raw error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(fetchJSON('https://example.test/x')).rejects.toBeInstanceOf(FetchError);
  });
});

describe('backoffDelay', () => {
  it('grows with attempt count', () => {
    const early = Array.from({ length: 40 }, () => backoffDelay(1, 1000));
    const later = Array.from({ length: 40 }, () => backoffDelay(4, 1000));
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(later)).toBeGreaterThan(mean(early));
  });

  it('never exceeds the configured ceiling', () => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      expect(backoffDelay(attempt, 1000)).toBeLessThanOrEqual(CONFIG.MAX_BACKOFF_MS);
    }
  });

  it('applies jitter so retries do not synchronise across tabs', () => {
    const samples = new Set(Array.from({ length: 50 }, () => backoffDelay(3, 1000)));
    expect(samples.size).toBeGreaterThan(1);
  });

  it('stays positive', () => {
    expect(backoffDelay(0, 1000)).toBeGreaterThan(0);
  });
});

describe('waitFor', () => {
  it('keeps to the usual round while a source answers', () => {
    expect(waitFor(60_000, 0)).toBe(60_000);
    expect(waitFor(150_000, 0)).toBe(150_000);
  });

  it('tries again soon after a failure, then leaves twice as long each time', () => {
    expect([1, 2, 3, 4].map((failures) => waitFor(60_000, failures))).toEqual([
      30_000, 60_000, 120_000, 240_000,
    ]);
  });

  it('never leaves a source alone for more than five minutes', () => {
    expect(waitFor(60_000, 5)).toBe(300_000);
    expect(waitFor(60_000, 40)).toBe(300_000);
  });
});
