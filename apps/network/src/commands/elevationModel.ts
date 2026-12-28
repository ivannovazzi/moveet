import fs from "fs";
import path from "path";
import { promisify } from "util";
import zlib from "zlib";

/**
 * Heights above sea level from Copernicus GLO-30, an open model of the Earth's
 * surface with a point about every 30 m, read from its public bucket on AWS. No
 * account is needed.
 *
 * The bucket holds one cloud-optimized GeoTIFF of about 40 MB per square degree,
 * cut into blocks of 1024 x 1024 points. Only the start of a file, which says where
 * its blocks are, and the blocks under the points asked for are downloaded, some
 * 2.5 MB each, and kept in the cache directory for later builds.
 *
 * All files are written the same way (see the bucket's readme.html), so this reads
 * exactly that layout and refuses anything else, rather than being a GeoTIFF reader.
 */
const HOST = "https://copernicus-dem-30m.s3.eu-central-1.amazonaws.com";

/** Rows per degree of latitude; the columns get fewer towards the poles. */
const ROWS = 3600;
const BLOCK = 1024;
/** The start of a file, which holds the block index with room to spare. */
const HEAD_BYTES = 65_536;
/** An incompressible block; the real ones are far below it. */
const MAX_BLOCK_BYTES = BLOCK * BLOCK * 4 + HEAD_BYTES;
/** A square degree has 16 blocks at most: this is a region, not a city. */
const MAX_BLOCKS = 64;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const TOTAL_TIMEOUT_MS = 120_000;
const PARALLEL = 4;

/**
 * Fetches bytes `start` to `end`, both included, of a file, or null when there is
 * no such file. Injectable, so that tests need no network.
 */
export type RangeFetcher = (
  url: string,
  start: number,
  end: number,
  signal: AbortSignal
) => Promise<Uint8Array | null>;

export interface ElevationOptions {
  /** Where downloaded blocks are kept between builds. */
  cacheDir: string;
  fetchRange?: RangeFetcher;
  maxCacheBytes?: number;
}

/** Height in metres at a place, or NaN where the model has none. */
export type HeightAt = (lon: number, lat: number) => number;

export const fetchRange: RangeFetcher = async (url, start, end, signal) => {
  const response = await fetch(url, {
    headers: {
      Range: `bytes=${start}-${end}`,
      "User-Agent": "moveet-map-build",
    },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (response.status !== 206 || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} from the elevation model`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > end - start + 1) throw new Error("The elevation model sent more than asked for");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

/** Points per degree of longitude in the file whose south-west corner is at `lat`. */
export function columnsAt(lat: number): number {
  const nearest = Math.min(Math.abs(lat), Math.abs(lat + 1));
  if (nearest < 50) return 3600;
  if (nearest < 60) return 2400;
  if (nearest < 70) return 1800;
  if (nearest < 80) return 1200;
  return nearest < 85 ? 720 : 360;
}

/** Name of the file whose south-west corner is at a whole degree. */
export function fileName(lat: number, lon: number): string {
  const ns = `${lat < 0 ? "S" : "N"}${String(Math.abs(lat)).padStart(2, "0")}`;
  const ew = `${lon < 0 ? "W" : "E"}${String(Math.abs(lon)).padStart(3, "0")}`;
  return `Copernicus_DSM_COG_10_${ns}_00_${ew}_00_DEM`;
}

interface BlockId {
  lat: number;
  lon: number;
  row: number;
  column: number;
}

/** Where a point of the global grid is: `y` counts rows southwards from the equator. */
function locate(y: number, x: number, lat: number, columns: number): BlockId & { at: number } {
  const lon = Math.floor(x / columns);
  const inRow = y + (lat + 1) * ROWS;
  const inColumn = x - lon * columns;
  return {
    lat,
    lon: ((((lon + 180) % 360) + 360) % 360) - 180,
    row: Math.floor(inRow / BLOCK),
    column: Math.floor(inColumn / BLOCK),
    at: (inRow % BLOCK) * BLOCK + (inColumn % BLOCK),
  };
}

const keyOf = ({ lat, lon, row, column }: BlockId) => `${lat},${lon},${row},${column}`;

/**
 * The four points around a place and their shares of its height. A file covers the
 * degree south of its first row, which is on the whole degree itself.
 */
function* around(lon: number, lat: number): Generator<[BlockId & { at: number }, number]> {
  const y = -lat * ROWS;
  const top = Math.floor(y);
  for (const row of [top, top + 1]) {
    const corner = -Math.floor(row / ROWS) - 1;
    const columns = columnsAt(corner);
    const x = lon * columns;
    const left = Math.floor(x);
    const rowShare = 1 - Math.abs(y - row);
    yield [locate(row, left, corner, columns), rowShare * (1 - (x - left))];
    yield [locate(row, left + 1, corner, columns), rowShare * (x - left)];
  }
}

/** The tags of a file's first image, by number. */
function readTags(head: Uint8Array): Map<number, number[]> {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (view.getUint32(0, true) !== 0x002a4949) throw new Error("Not a TIFF file");
  const directory = view.getUint32(4, true);
  const tags = new Map<number, number[]>();
  for (let i = 0; i < view.getUint16(directory, true); i++) {
    const entry = directory + 2 + i * 12;
    const type = view.getUint16(entry + 2, true);
    const count = view.getUint32(entry + 4, true);
    // Whole numbers of two and four bytes; the tags needed here are no other type.
    const size = type === 3 ? 2 : type === 4 ? 4 : 0;
    if (size === 0) continue;
    const from = size * count <= 4 ? entry + 8 : view.getUint32(entry + 8, true);
    if (from + size * count > head.byteLength) continue;
    tags.set(
      view.getUint16(entry, true),
      Array.from({ length: count }, (_, k) =>
        size === 2 ? view.getUint16(from + 2 * k, true) : view.getUint32(from + 4 * k, true)
      )
    );
  }
  return tags;
}

/** Tag number, what it is, and the only value read here. */
const LAYOUT: [number, string, number][] = [
  [257, "height", ROWS],
  [258, "bits per point", 32],
  [259, "compression", 8],
  [277, "bands", 1],
  [317, "predictor", 3],
  [322, "block width", BLOCK],
  [323, "block height", BLOCK],
  [339, "number format", 3],
];

/** Offset and length of every block of a file. */
function readIndex(head: Uint8Array, columns: number): { offsets: number[]; lengths: number[] } {
  const tags = readTags(head);
  for (const [tag, what, expected] of [...LAYOUT, [256, "width", columns] as const]) {
    const value = tags.get(tag)?.[0];
    if (value !== expected) throw new Error(`Elevation file with ${what} ${value}`);
  }
  const offsets = tags.get(324);
  const lengths = tags.get(325);
  if (!offsets || offsets.length !== lengths?.length) throw new Error("Elevation file, no blocks");
  return { offsets, lengths };
}

const inflate = promisify(zlib.inflate);

/**
 * Undoes the compression and TIFF's floating point predictor: in each row all first
 * bytes of the numbers come first, then all second ones, and so on, each byte as the
 * difference to the one before.
 */
async function decode(packed: Uint8Array): Promise<Float32Array> {
  const bytes = await inflate(packed, { maxOutputLength: BLOCK * BLOCK * 4 });
  if (bytes.length !== BLOCK * BLOCK * 4) throw new Error("Elevation block of the wrong size");
  const heights = new Float32Array(BLOCK * BLOCK);
  const row = new DataView(new ArrayBuffer(BLOCK * 4));
  for (let y = 0; y < BLOCK; y++) {
    const start = y * BLOCK * 4;
    let value = 0;
    for (let i = 0; i < BLOCK * 4; i++) {
      value = (value + bytes[start + i]) & 0xff;
      row.setUint8((i % BLOCK) * 4 + Math.floor(i / BLOCK), value);
    }
    for (let x = 0; x < BLOCK; x++) heights[y * BLOCK + x] = row.getFloat32(x * 4);
  }
  return heights;
}

/** Downloaded pieces on disk, the ones not used for longest making room for new ones. */
class PieceCache {
  constructor(
    private readonly dir: string,
    private readonly maxBytes: number
  ) {}

  read(name: string): Uint8Array | null {
    const file = path.join(this.dir, name);
    try {
      const bytes = fs.readFileSync(file);
      const now = new Date();
      fs.utimesSync(file, now, now);
      return bytes;
    } catch {
      return null;
    }
  }

  /** A cache that cannot be written to costs a later build a download, no more. */
  write(name: string, bytes: Uint8Array): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, name);
      fs.writeFileSync(`${file}.part`, bytes);
      fs.renameSync(`${file}.part`, file);
    } catch (error) {
      console.warn(`Could not cache ${name}: ${error}`);
    }
  }

  remove(name: string): void {
    fs.rmSync(path.join(this.dir, name), { force: true });
  }

  trim(): void {
    if (!fs.existsSync(this.dir)) return;
    const files = fs
      .readdirSync(this.dir)
      .map((name) => {
        const { size, mtimeMs } = fs.statSync(path.join(this.dir, name));
        return { name, size, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const { name, size } of files) {
      total += size;
      if (total > this.maxBytes || name.endsWith(".part")) this.remove(name);
    }
  }
}

/** Reads a piece from the cache, or downloads it when it is not there or not readable. */
async function piece<T>(
  cache: PieceCache,
  name: string,
  download: () => Promise<Uint8Array | null>,
  parse: (bytes: Uint8Array) => T | Promise<T>
): Promise<T | null> {
  const cached = cache.read(name);
  if (cached) {
    try {
      return await parse(cached);
    } catch {
      cache.remove(name);
    }
  }
  const bytes = await download();
  if (!bytes) return null;
  const parsed = await parse(bytes);
  cache.write(name, bytes);
  return parsed;
}

/**
 * Loads the part of the model under `places` (`[lon, lat]`). Throws when it cannot be
 * had. The open sea has no files, and neither have a few countries whose heights are
 * not released: there the result is NaN.
 */
export async function loadElevation(
  places: readonly (readonly number[])[],
  options: ElevationOptions
): Promise<HeightAt> {
  const needed = new Map<string, BlockId>();
  for (const [lon, lat] of places) {
    for (const [id] of around(lon, lat)) {
      const key = keyOf(id);
      if (!needed.has(key)) needed.set(key, id);
    }
    if (needed.size > MAX_BLOCKS) throw new Error("The area is too large to download heights for");
  }

  const get = options.fetchRange ?? fetchRange;
  const cache = new PieceCache(
    path.join(options.cacheDir, "elevation"),
    options.maxCacheBytes ?? MAX_CACHE_BYTES
  );
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]);
  const indexes = new Map<string, Promise<ReturnType<typeof readIndex> | null>>();
  const blocks = new Map<string, Float32Array>();

  const load = async (key: string, { lat, lon, row, column }: BlockId): Promise<void> => {
    const name = fileName(lat, lon);
    const url = `${HOST}/${name}/${name}.tif`;
    const columns = columnsAt(lat);
    let pending = indexes.get(name);
    if (!pending) {
      pending = piece(
        cache,
        `${name}.head`,
        () => get(url, 0, HEAD_BYTES - 1, signal),
        (head) => readIndex(head, columns)
      );
      indexes.set(name, pending);
    }
    const index = await pending;
    if (!index) return;
    const i = row * Math.ceil(columns / BLOCK) + column;
    const [offset, length] = [index.offsets[i], index.lengths[i]];
    if (!(length > 0 && length <= MAX_BLOCK_BYTES)) throw new Error("Elevation block without data");
    const heights = await piece(
      cache,
      `${name}-${i}.block`,
      () => get(url, offset, offset + length - 1, signal),
      decode
    );
    if (heights) blocks.set(key, heights);
  };

  const queue = [...needed];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await load(...next);
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  } finally {
    // After a failure the other downloads are of no use any more.
    stop.abort();
    cache.trim();
  }

  return (lon, lat) => {
    let sum = 0;
    let shares = 0;
    for (const [id, share] of around(lon, lat)) {
      const height = blocks.get(keyOf(id))?.[id.at];
      if (height === undefined || !Number.isFinite(height)) continue;
      sum += height * share;
      shares += share;
    }
    return shares > 1e-6 ? sum / shares : Number.NaN;
  };
}
