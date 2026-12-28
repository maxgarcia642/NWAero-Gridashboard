/**
 * Reads pixels straight out of a cloud-optimised GeoTIFF.
 *
 * Sentinel-2 scenes and USDA aerial photos are published as files of 0.3 to
 * 2 GB. A cloud-optimised GeoTIFF keeps its table of contents at the front and
 * its pixels in small compressed blocks at several zoom levels, so a browser
 * can ask for just the few blocks on screen.
 *
 * This reads exactly the kind of file those two archives contain: tiled, 8-bit,
 * deflate-compressed, interleaved bands, classic TIFF or BigTIFF. Anything else
 * is refused with a clear error rather than drawn wrongly.
 */

const FIRST_READ = 65_536;

const TAG = {
  subfileType: 254,
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  samplesPerPixel: 277,
  planarConfig: 284,
  predictor: 317,
  tileWidth: 322,
  tileHeight: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  pixelScale: 33550,
  tiepoint: 33922,
};
const WANTED = new Set(Object.values(TAG));

const TYPE_SIZE = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
  16: 8,
  17: 8,
  18: 8,
};

/** Thrown when the table of contents runs past the bytes read so far. */
class NeedMoreBytes extends Error {
  constructor(needed) {
    super(`The file header needs ${needed} bytes`);
    this.needed = needed;
  }
}

/** Parses the header of a TIFF into its image list, largest image first. */
export function parseHeader(buffer) {
  const view = new DataView(buffer);
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) throw new Error('Not a TIFF file');
  const le = order === 0x4949;
  const magic = view.getUint16(2, le);
  if (magic !== 42 && magic !== 43) throw new Error('Not a TIFF file');
  const big = magic === 43;

  const need = (end) => {
    if (end > buffer.byteLength) throw new NeedMoreBytes(end);
  };
  const long = (at) => (big ? Number(view.getBigUint64(at, le)) : view.getUint32(at, le));
  const read = (type, at) => {
    if (type === 3) return view.getUint16(at, le);
    if (type === 4 || type === 13) return view.getUint32(at, le);
    if (type === 12) return view.getFloat64(at, le);
    if (type === 16 || type === 18) return Number(view.getBigUint64(at, le));
    if (type === 1 || type === 7) return view.getUint8(at);
    throw new Error(`Unsupported TIFF field type ${type}`);
  };

  const countSize = big ? 8 : 2;
  const entrySize = big ? 20 : 12;
  const inline = big ? 8 : 4;
  const images = [];
  let missing = 0;
  let at = long(big ? 8 : 4);

  while (at) {
    need(at + countSize);
    const count = big ? Number(view.getBigUint64(at, le)) : view.getUint16(at, le);
    const next = at + countSize + count * entrySize;
    need(next + inline);
    const tags = {};
    for (let i = 0; i < count; i += 1) {
      const entry = at + countSize + i * entrySize;
      const tag = view.getUint16(entry, le);
      if (!WANTED.has(tag)) continue;
      const type = view.getUint16(entry + 2, le);
      const n = long(entry + 4);
      const size = n * (TYPE_SIZE[type] ?? 1);
      const from = size <= inline ? entry + 4 + inline : long(entry + 4 + inline);
      if (from + size > buffer.byteLength) {
        // Keep going, so one more request can cover every missing table.
        missing = Math.max(missing, from + size);
        continue;
      }
      const step = TYPE_SIZE[type];
      tags[tag] = Array.from({ length: n }, (_, k) => read(type, from + k * step));
    }
    images.push(tags);
    at = long(next);
  }
  if (missing) throw new NeedMoreBytes(missing);
  return images;
}

/** Turns the raw image list into zoom levels, checking the file is one we can read. */
export function toLevels(images) {
  const one = (tags, tag, fallback) => tags[tag]?.[0] ?? fallback;
  // Bit 4 of the subfile type marks a transparency mask, which is not a picture.
  const pictures = images.filter((tags) => !(one(tags, TAG.subfileType, 0) & 4));
  const [first] = pictures;
  if (!first?.[TAG.tileOffsets]) throw new Error('The image is not stored in blocks');
  if (one(first, TAG.compression) !== 8) throw new Error('Unsupported image compression');
  if (one(first, TAG.planarConfig, 1) !== 1) throw new Error('Unsupported band layout');
  if (first[TAG.bitsPerSample]?.some((bits) => bits !== 8))
    throw new Error('Unsupported bit depth');
  const scale = first[TAG.pixelScale];
  const tie = first[TAG.tiepoint];
  if (!scale || !tie) throw new Error('The image has no position');

  const width = one(first, TAG.width);
  const levels = pictures.map((tags) => {
    const level = {
      width: one(tags, TAG.width),
      height: one(tags, TAG.height),
      blockWidth: one(tags, TAG.tileWidth),
      blockHeight: one(tags, TAG.tileHeight),
      offsets: tags[TAG.tileOffsets],
      byteCounts: tags[TAG.tileByteCounts],
      predictor: one(tags, TAG.predictor, 1),
    };
    level.cols = Math.ceil(level.width / level.blockWidth);
    level.resolution = (scale[0] * width) / level.width;
    return level;
  });
  levels.sort((a, b) => a.resolution - b.resolution);

  return {
    bands: one(first, TAG.samplesPerPixel, 1),
    originE: tie[3] - tie[0] * scale[0],
    originN: tie[4] + tie[1] * scale[1],
    levels,
  };
}

/**
 * How long the files may keep silent before a read is given up, in
 * milliseconds. How long a read takes says little: a block of a satellite scene
 * is about 2 MB, and a weak connection brings it slowly but steadily. Silence
 * says that the connection has gone.
 *
 * It is the silence of all reads together, not of one. A browser sends six
 * requests at a time to one server and keeps the rest waiting, so on a weak
 * connection a read hears nothing for minutes while the ones before it come in.
 * One that has stalled by itself is given up once the others are through.
 */
const SILENCE = 20_000;
/** How often a read looks whether anything has come in. */
const LOOK_EVERY = 5_000;

/** Counts the parts of all files as they come in. */
let heard = 0;

/** Calls a request off when the files have been silent for too long. Returns how to stop watching. */
function watchSilence(request) {
  let last = heard;
  let quiet = 0;
  const timer = setInterval(() => {
    quiet = heard === last ? quiet + LOOK_EVERY : 0;
    last = heard;
    if (quiet >= SILENCE) {
      request.abort(new DOMException('The image files stopped answering', 'TimeoutError'));
    }
  }, LOOK_EVERY);
  return () => clearInterval(timer);
}

/** Takes a body in part by part, so that each part counts as a sign of life. */
async function collect(body, signal) {
  signal.throwIfAborted();
  const reader = body.getReader();
  // Not every body ends by itself when its request is called off.
  const stop = () => reader.cancel(signal.reason).catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  const parts = [];
  let length = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      heard += 1;
      parts.push(next.value);
      length += next.value.byteLength;
    }
    // A body that was ended by the line above looks as if it had come to its end.
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', stop);
  }
  const whole = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole.buffer;
}

/**
 * Reads one part of a file. A read that has stalled is given up, so that the
 * map can say that a part is missing and ask for it again. Left alone, it would
 * keep its square of the map waiting for as long as the page is open.
 */
async function readRange(url, start, end, signal) {
  signal?.throwIfAborted();
  const request = new AbortController();
  const leave = () => request.abort(signal.reason);
  signal?.addEventListener('abort', leave, { once: true });
  const unwatch = watchSilence(request);
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${end - 1}` },
      credentials: 'omit',
      signal: request.signal,
    });
    heard += 1;
    if (response.status !== 206) throw new Error(`Image file returned HTTP ${response.status}`);
    return await collect(response.body, request.signal);
  } finally {
    unwatch();
    signal?.removeEventListener('abort', leave);
    // Nothing more is wanted. A server that ignores the range would go on to send its whole file.
    request.abort();
  }
}

/** Undoes TIFF predictor 2, which stores each value as the change from its left neighbour. */
export function undoPredictor(pixels, width, bands) {
  const stride = width * bands;
  for (let row = 0; row < pixels.length; row += stride) {
    for (let i = row + bands; i < row + stride; i += 1) {
      pixels[i] = (pixels[i] + pixels[i - bands]) & 255;
    }
  }
  return pixels;
}

export async function inflate(compressed) {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Opens a file: one request, or two when its table of contents is unusually long. */
export async function openCog(url, signal) {
  let header = await readRange(url, 0, FIRST_READ, signal);
  try {
    return { url, ...toLevels(parseHeader(header)) };
  } catch (error) {
    if (!(error instanceof NeedMoreBytes)) throw error;
    header = await readRange(url, 0, error.needed + 4096, signal);
    return { url, ...toLevels(parseHeader(header)) };
  }
}

/** One decoded block, or null where the file holds no data. */
export async function readBlock(cog, level, col, row, signal) {
  const index = row * level.cols + col;
  const size = level.byteCounts[index];
  if (!size) return null;
  const start = level.offsets[index];
  const pixels = await inflate(await readRange(cog.url, start, start + size, signal));
  if (level.predictor === 2) undoPredictor(pixels, level.blockWidth, cog.bands);
  return pixels;
}
