/**
 * Tests for reading satellite and aerial image files, down to single pixels.
 *
 * The files made here are real GeoTIFFs in miniature. Their colours say where
 * each pixel is, red for the column and green for the row, so a picture that is
 * shifted, flipped or read from the wrong block cannot pass.
 *
 * @vitest-environment node
 */

import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCog, parseHeader, readBlock, toLevels, undoPredictor } from '../src/map/cog.js';
import { lonLatToTile, tileToLonLat, toUtm15 } from '../src/map/geo.js';
import { SharedCache } from '../src/map/shared-cache.js';
import { drawImage, pickLevel } from '../src/map/warp.js';
import { stubNetwork } from './helpers.js';

const BLOCK = 64;
const FILE = 'https://files.test/image.tif';
const TILE = { z: 14, size: 256 };
{
  const { x, y } = lonLatToTile(-94.13, 36.19, TILE.z);
  Object.assign(TILE, { x: Math.floor(x), y: Math.floor(y) });
}
/** North-west corner of the pictures: a little outside the tile they are drawn into. */
const corner = tileToLonLat(TILE.x, TILE.y, TILE.z);
const utm = toUtm15(corner.lon, corner.lat);
const ORIGIN = [Math.floor(utm.e) - 250, Math.floor(utm.n) + 250];

afterEach(() => vi.unstubAllGlobals());

/* ---------------- making a file ---------------- */

const colourOf = (scale) => (col, row) => [
  scale * (col + 0.5) - 0.5,
  scale * (row + 0.5) - 0.5,
  99,
];

/** Cuts a picture into blocks, stores the changes from pixel to pixel, and compresses them. */
function makeBlocks(width, height, colour) {
  const blocks = [];
  for (let top = 0; top < height; top += BLOCK) {
    for (let left = 0; left < width; left += BLOCK) {
      const pixels = Buffer.alloc(BLOCK * BLOCK * 3);
      for (let row = 0; row < BLOCK; row += 1) {
        let before = [0, 0, 0];
        for (let col = 0; col < BLOCK; col += 1) {
          const now = colour(left + col, top + row).map(Math.round);
          now.forEach((value, band) => {
            pixels[(row * BLOCK + col) * 3 + band] = (value - before[band]) & 255;
          });
          before = now;
        }
      }
      blocks.push(deflateSync(pixels));
    }
  }
  return blocks;
}

const FIELD_SIZE = { 3: 2, 4: 4, 12: 8, 16: 8 };

/**
 * @param {{ big?: boolean, gap?: number, change?: object, colour?: Function }} options
 *   gap moves the block tables further back; change replaces single header fields
 */
function makeFile({ big = false, gap = 0, change = {}, colour = colourOf } = {}) {
  const inline = big ? 8 : 4;
  const images = [
    { size: 256, metres: 10, blocks: makeBlocks(256, 256, colour(1)) },
    { size: 128, metres: 20, blocks: makeBlocks(128, 128, colour(2)) },
  ];
  const directories = images.map(({ size, metres, blocks }, i) => ({
    254: [4, [i ? 1 : 0]],
    256: [3, [size]],
    257: [3, [size]],
    258: [3, [8, 8, 8]],
    259: [3, [8]],
    277: [3, [3]],
    284: [3, [1]],
    317: [3, [2]],
    322: [3, [BLOCK]],
    323: [3, [BLOCK]],
    324: [big ? 16 : 4, blocks.map(() => 0)],
    325: [4, blocks.map((block) => block.length)],
    ...(i ? {} : { 33550: [12, [metres, metres, 0]], 33922: [12, [0, 0, 0, ...ORIGIN, 0]] }),
    ...change,
  }));

  let end = big ? 16 : 8;
  const place = (bytes) => {
    const at = end;
    end += bytes;
    return at;
  };
  const starts = directories.map((tags) =>
    place((big ? 8 : 2) + Object.keys(tags).length * (big ? 20 : 12) + inline),
  );
  place(gap);
  const tables = directories.map((tags) =>
    Object.values(tags).map(([type, values]) => {
      const bytes = FIELD_SIZE[type] * values.length;
      return bytes > inline ? place(bytes) : null;
    }),
  );
  directories.forEach((tags, i) => {
    if (!change[324]) tags[324][1] = images[i].blocks.map((block) => place(block.length));
  });

  const file = new Uint8Array(end);
  const view = new DataView(file.buffer);
  const put = {
    3: (at, value) => view.setUint16(at, value, true),
    4: (at, value) => view.setUint32(at, value, true),
    12: (at, value) => view.setFloat64(at, value, true),
    16: (at, value) => view.setBigUint64(at, BigInt(value), true),
  };
  const putLong = big ? put[16] : put[4];
  file.set([0x49, 0x49, big ? 43 : 42, 0, ...(big ? [8] : [])]);
  putLong(big ? 8 : 4, starts[0]);
  directories.forEach((tags, i) => {
    const fields = Object.entries(tags);
    let at = starts[i];
    (big ? put[16] : put[3])(at, fields.length);
    at += big ? 8 : 2;
    fields.forEach(([tag, [type, values]], k) => {
      put[3](at, Number(tag));
      put[3](at + 2, type);
      putLong(at + 4, values.length);
      const table = tables[i][k];
      if (table !== null) putLong(at + 4 + inline, table);
      values.forEach((value, n) => {
        put[type]((table ?? at + 4 + inline) + n * FIELD_SIZE[type], value);
      });
      at += big ? 20 : 12;
    });
    putLong(at, starts[i + 1] ?? 0);
    if (!change[324]) tags[324][1].forEach((from, n) => void file.set(images[i].blocks[n], from));
  });
  return file;
}

/** Serves a file in pieces, as the archives do. */
const serve = (file) =>
  stubNetwork([
    [
      FILE,
      (_url, { headers }) => {
        const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
        return new Response(file.slice(Number(from), Number(to) + 1), { status: 206 });
      },
    ],
  ]);

const read = (file) => toLevels(parseHeader(file.buffer));

/* ---------------- reading it back ---------------- */

describe('an image file', () => {
  it.each([
    ['classic TIFF', false],
    ['BigTIFF', true],
  ])('is understood as %s', (_name, big) => {
    const { bands, originE, originN, levels } = read(makeFile({ big }));
    expect({ bands, originE, originN }).toEqual({
      bands: 3,
      originE: ORIGIN[0],
      originN: ORIGIN[1],
    });
    expect(levels.map(({ width, resolution, cols }) => [width, resolution, cols])).toEqual([
      [256, 10, 4],
      [128, 20, 2],
    ]);
  });

  it('is opened with one request and read block by block', async () => {
    const requests = serve(makeFile());
    const cog = await openCog(FILE);
    expect(requests).toHaveLength(1);
    const pixels = await readBlock(cog, cog.levels[0], 2, 1);
    expect(pixels).toHaveLength(BLOCK * BLOCK * 3);
    // First and last pixel of the third block in the second row.
    expect([...pixels.slice(0, 3)]).toEqual([128, 64, 99]);
    expect([...pixels.slice(-3)]).toEqual([191, 127, 99]);
    expect(requests).toHaveLength(2);
  });

  it('takes a second request when its table of contents is unusually long', async () => {
    const requests = serve(makeFile({ gap: 70_000 }));
    const cog = await openCog(FILE);
    expect(cog.levels).toHaveLength(2);
    expect(requests).toHaveLength(2);
    expect([...(await readBlock(cog, cog.levels[0], 0, 0)).slice(0, 3)]).toEqual([0, 0, 99]);
  });

  it('has nothing where a block was left out', async () => {
    const none = Array(16).fill(0);
    serve(makeFile({ change: { 324: [4, none], 325: [4, none] } }));
    const cog = await openCog(FILE);
    await expect(readBlock(cog, cog.levels[0], 0, 0)).resolves.toBeNull();
  });

  it.each([
    ['another compression', { 259: [3, [5]] }, 'compression'],
    ['16 bits per colour', { 258: [3, [16, 16, 16]] }, 'bit depth'],
    ['colours stored apart', { 284: [3, [2]] }, 'band layout'],
  ])('is refused, not drawn wrongly, when it has %s', (_what, change, message) => {
    expect(() => read(makeFile({ change }))).toThrow(message);
  });

  it('is refused when it is not an image, or the server ignores the range', async () => {
    expect(() => parseHeader(Buffer.from('<html><body>Not here').buffer.slice(0, 20))).toThrow();
    stubNetwork([[FILE, new Response(makeFile())]]); // 200: the whole file, up to 2 GB.
    await expect(openCog(FILE)).rejects.toThrow('HTTP 200');
  });

  it('stores changes between neighbours, which wrap around at 256', () => {
    expect([...undoPredictor(Uint8Array.of(250, 10, 10, 1, 2, 3), 3, 1)]).toEqual([
      250, 4, 14, 1, 3, 6,
    ]);
  });
});

/* ---------------- when a file stops answering ---------------- */

describe('a read of an image file', () => {
  const OTHER = 'https://files.test/other.tif';
  const file = makeFile();

  /** The bytes that a request asks for. */
  const asked = ({ headers }) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
    return file.slice(Number(from), Number(to) + 1);
  };
  const atOnce = (_url, options) => new Response(asked(options), { status: 206 });
  /** Five parts with twelve seconds before each: a minute for one read. */
  const slowly = (_url, options) => {
    const bytes = asked(options);
    const size = Math.ceil(bytes.length / 5);
    const body = new ReadableStream({
      async start(controller) {
        for (let at = 0; at < bytes.length; at += size) {
          await new Promise((resolve) => setTimeout(resolve, 12_000));
          controller.enqueue(bytes.slice(at, at + size));
        }
        controller.close();
      },
    });
    return new Response(body, { status: 206 });
  };
  /** As a connection that has gone: no answer, and no error either. */
  const never = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('is given up when nothing has come in for twenty seconds', async () => {
    stubNetwork([[FILE, never]]);
    const failed = vi.fn();
    openCog(FILE).catch(failed);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed.mock.calls[0][0]).toMatchObject({ name: 'TimeoutError' });
  });

  it('is given up when a file breaks off halfway', async () => {
    const body = new ReadableStream({
      start: (controller) => controller.enqueue(file.slice(0, 500)),
    });
    stubNetwork([[FILE, new Response(body, { status: 206 })]]);
    const failed = vi.fn();
    openCog(FILE).catch(failed);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(failed).not.toHaveBeenCalled();
    // It looks every five seconds, so the silence can last that much longer.
    await vi.advanceTimersByTimeAsync(5_001);
    expect(failed.mock.calls[0][0]).toMatchObject({ name: 'TimeoutError' });
  });

  it('goes on for as long as parts keep coming, however slowly', async () => {
    stubNetwork([[FILE, slowly]]);
    const reading = openCog(FILE).then((cog) => readBlock(cog, cog.levels[0], 2, 1));
    // One minute for the table of contents and one for the block.
    await vi.advanceTimersByTimeAsync(121_000);
    expect([...(await reading).slice(0, 3)]).toEqual([128, 64, 99]);
  });

  it('waits its turn for as long as another read still comes in', async () => {
    // A browser holds a request back while six others to the same server are under way.
    const held = async (url, options) => {
      await new Promise((resolve) => setTimeout(resolve, 50_000));
      return atOnce(url, options);
    };
    stubNetwork([
      [FILE, slowly],
      [OTHER, held],
    ]);
    const both = Promise.all([openCog(FILE), openCog(OTHER)]);
    await vi.advanceTimersByTimeAsync(61_000);
    const [, last] = await both;
    expect(last.levels).toHaveLength(2);
  });

  it('ends at once when its part of the map has gone out of view, and lets the file go', async () => {
    const cancel = vi.fn();
    stubNetwork([[FILE, new Response(new ReadableStream({ cancel }), { status: 206 })]]);
    const tile = new AbortController();
    const outcome = expect(openCog(FILE, tile.signal)).rejects.toThrow('out of view');
    await vi.advanceTimersByTimeAsync(0);
    tile.abort(new Error('out of view'));
    await outcome;
    expect(cancel).toHaveBeenCalledTimes(1);
    // And nothing is left behind that would go off later.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is not started for a part of the map that has already gone', async () => {
    const requests = stubNetwork([[FILE, atOnce]]);
    await expect(openCog(FILE, AbortSignal.abort(new Error('gone')))).rejects.toThrow('gone');
    expect(requests).toHaveLength(0);
  });
});

/* ---------------- drawing it on the map ---------------- */

const open = (options) => {
  const file = makeFile(options);
  const cog = { url: FILE, ...read(file) };
  serve(file);
  return { cog, loadBlock: vi.fn((...where) => readBlock(...where)) };
};
const emptyTile = () => new Uint8ClampedArray(256 * 256 * 4);
const pixel = (out, x, y) => [...out.slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)];

describe('drawing an image into a map tile', () => {
  it('puts every pixel where it belongs', async () => {
    const { cog, loadBlock } = open();
    const out = emptyTile();
    await expect(drawImage(out, TILE, cog, loadBlock)).resolves.toBe(true);
    let worst = 0;
    for (let y = 0; y < 256; y += 5) {
      for (let x = 0; x < 256; x += 5) {
        const { lon, lat } = tileToLonLat(TILE.x + (x + 0.5) / 256, TILE.y + (y + 0.5) / 256, 14);
        const { e, n } = toUtm15(lon, lat);
        const [red, green, blue, alpha] = pixel(out, x, y);
        worst = Math.max(
          worst,
          Math.abs(red - ((e - ORIGIN[0]) / 10 - 0.5)),
          Math.abs(green - ((ORIGIN[1] - n) / 10 - 0.5)),
        );
        expect([blue, alpha]).toEqual([99, 255]);
      }
    }
    // Colours are whole numbers, so half a pixel is the best that can be measured.
    expect(worst).toBeLessThan(0.52);
  });

  it('uses the coarse copy when zoomed out, and does not download the fine one', async () => {
    const { cog, loadBlock } = open();
    const parent = { z: 13, x: TILE.x >> 1, y: TILE.y >> 1, size: 256 };
    await drawImage(emptyTile(), parent, cog, loadBlock);
    expect(new Set(loadBlock.mock.calls.map(([, level]) => level.width))).toEqual(new Set([128]));
    expect(pickLevel(cog.levels, 7.7).width).toBe(256);
    expect(pickLevel(cog.levels, 0.1).width).toBe(256);
    expect(pickLevel(cog.levels, 500).width).toBe(128);
  });

  it('reads only the blocks under its part of the tile', async () => {
    const { cog, loadBlock } = open();
    const out = emptyTile();
    await drawImage(out, TILE, cog, loadBlock, { clip: [0, 0, 64, 64] });
    expect(loadBlock.mock.calls.length).toBeLessThan(9);
    expect(pixel(out, 63, 63)[3]).toBe(255);
    expect(pixel(out, 64, 63)[3]).toBe(0);
    expect(pixel(out, 200, 200)[3]).toBe(0);
  });

  it('leaves gaps in a scene for the next one, and never paints over a finished pixel', async () => {
    const half = () => (col) => (col < 128 ? [0, 0, 0] : [200, 0, 0]);
    const out = emptyTile();
    const first = open({ colour: half });
    await drawImage(out, TILE, first.cog, first.loadBlock, { nodata: true });
    expect(pixel(out, 5, 100)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 250, 100)).toEqual([200, 0, 0, 255]);

    const second = open({ colour: () => () => [0, 80, 0] });
    await drawImage(out, TILE, second.cog, second.loadBlock, { nodata: true });
    expect(pixel(out, 5, 100)).toEqual([0, 80, 0, 255]);
    expect(pixel(out, 250, 100)).toEqual([200, 0, 0, 255]);
  });

  it('does nothing for a tile the image does not reach', async () => {
    const { cog, loadBlock } = open();
    const far = { ...TILE, x: TILE.x + 40 };
    await expect(drawImage(emptyTile(), far, cog, loadBlock)).resolves.toBe(false);
    expect(loadBlock).not.toHaveBeenCalled();
  });
});

/* ---------------- sharing downloads ---------------- */

describe('SharedCache', () => {
  const pending = () => {
    const job = {};
    job.load = vi.fn((signal) => {
      job.signal = signal;
      return new Promise((resolve, reject) => {
        job.resolve = resolve;
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    return job;
  };

  it('downloads once for everyone who is waiting', async () => {
    const cache = new SharedCache(1000);
    const job = pending();
    const one = cache.get('a', job.load, new AbortController().signal);
    const two = cache.get('a', job.load, new AbortController().signal);
    job.resolve(new Uint8Array(10));
    expect(await one).toBe(await two);
    await cache.get('a', job.load);
    expect(job.load).toHaveBeenCalledTimes(1);
    expect(cache.bytes).toBe(10);
  });

  it('cancels a download only when nobody is waiting any more', async () => {
    const cache = new SharedCache(1000);
    const job = pending();
    const [a, b] = [new AbortController(), new AbortController()];
    const one = cache.get('a', job.load, a.signal);
    const two = cache.get('a', job.load, b.signal);
    a.abort();
    await expect(one).rejects.toThrow();
    expect(job.signal.aborted).toBe(false);
    b.abort();
    await expect(two).rejects.toThrow();
    expect(job.signal.aborted).toBe(true);
    expect(cache.size).toBe(0);
    await expect(cache.get('a', job.load, a.signal)).rejects.toThrow();
    expect(job.load).toHaveBeenCalledTimes(1);
  });

  it('does not count a download that still arrives after everyone has left', async () => {
    // Not every download can be stopped once it is under way.
    const cache = new SharedCache(1000);
    let arrive;
    const load = () =>
      new Promise((resolve) => {
        arrive = resolve;
      });
    const tile = new AbortController();
    const waiting = cache.get('a', load, tile.signal);
    tile.abort();
    await expect(waiting).rejects.toThrow();
    arrive(new Uint8Array(10));
    await Promise.resolve();
    expect(cache.size).toBe(0);
    // Counted without an entry, these bytes would never be taken off again.
    expect(cache.bytes).toBe(0);
  });

  it('tries again after a failure', async () => {
    const cache = new SharedCache(1000);
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue('fine');
    await expect(cache.get('a', load)).rejects.toThrow('down');
    await expect(cache.get('a', load)).resolves.toBe('fine');
  });

  it('drops what was used longest ago when it is full', async () => {
    const cache = new SharedCache(25);
    const load = vi.fn(async () => new Uint8Array(10));
    for (const key of ['a', 'b', 'a', 'c']) await cache.get(key, load);
    expect(cache.bytes).toBe(20);
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(3);
    await cache.get('b', load);
    expect(load).toHaveBeenCalledTimes(4);
  });
});
