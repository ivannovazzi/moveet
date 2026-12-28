import zlib from "zlib";
import type { RangeFetcher } from "./elevationModel.js";

/**
 * A stand-in for the bucket of the elevation model, for tests: files laid out like the
 * real ones, whose heights come from a function of the place. Heights are encoded as
 * the real ones are, with TIFF's floating point predictor.
 */
const BLOCK = 1024;

function encodeBlock(height: (row: number, column: number) => number): Uint8Array {
  const width = BLOCK * 4;
  const bytes = new Uint8Array(BLOCK * width);
  const numbers = new DataView(new ArrayBuffer(width));
  for (let y = 0; y < BLOCK; y++) {
    for (let x = 0; x < BLOCK; x++) numbers.setFloat32(x * 4, height(y, x));
    let before = 0;
    for (let i = 0; i < width; i++) {
      // All first bytes of the row's numbers, then all second ones, and so on.
      const byte = numbers.getUint8((i % BLOCK) * 4 + Math.floor(i / BLOCK));
      bytes[y * width + i] = byte - before;
      before = byte;
    }
  }
  return zlib.deflateSync(bytes, { level: 1 });
}

/** The start of a file. Block `i` is said to be at `(i + 1) * 10 MB`. */
function encodeHead(columns: number, length: number, changes: Record<number, number>): Buffer {
  const count = Math.ceil(3600 / BLOCK) * Math.ceil(columns / BLOCK);
  const single = {
    256: columns,
    257: 3600,
    258: 32,
    259: 8,
    277: 1,
    317: 3,
    322: BLOCK,
  };
  const tags = Object.entries({ ...single, 323: BLOCK, 339: 3, ...changes });
  const head = Buffer.alloc(65_536);
  head.write("II");
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length + 2, 8);
  let entry = 10;
  const write = (tag: number, type: number, n: number, value: number) => {
    head.writeUInt16LE(tag, entry);
    head.writeUInt16LE(type, entry + 2);
    head.writeUInt32LE(n, entry + 4);
    head.writeUInt32LE(value, entry + 8);
    entry += 12;
  };
  for (const [tag, value] of tags) write(Number(tag), 3, 1, value);
  write(324, 4, count, 1000);
  write(325, 4, count, 2000);
  for (let i = 0; i < count; i++) {
    head.writeUInt32LE((i + 1) * 10_000_000, 1000 + 4 * i);
    head.writeUInt32LE(length, 2000 + 4 * i);
  }
  return head;
}

export function fakeModel(
  heightAt: (lon: number, lat: number) => number,
  { missing = [] as string[], tags = {} as Record<number, number> } = {}
) {
  const requests: string[] = [];
  const fetchRange: RangeFetcher = async (url, start, end) => {
    const name = /([NS])(\d\d)_00_([EW])(\d{3})_00_DEM\.tif$/.exec(url);
    if (!name) throw new Error(`Unexpected URL ${url}`);
    const file = `${name[1]}${name[2]}${name[3]}${name[4]}`;
    requests.push(`${file} ${start}`);
    if (missing.includes(file)) return null;
    const lat = Number(name[2]) * (name[1] === "S" ? -1 : 1);
    const lon = Number(name[4]) * (name[3] === "W" ? -1 : 1);
    const columns = Math.abs(lat) < 50 ? 3600 : 2400;
    // Every block is said to have the same length, so they are padded to it.
    const length = 5_000_000 - 1_000_000;
    if (start === 0) return encodeHead(columns, length, tags);
    if (end - start + 1 !== length) throw new Error("Not the length of the block");
    const block = start / 10_000_000 - 1;
    const across = Math.ceil(columns / BLOCK);
    const [top, left] = [Math.floor(block / across) * BLOCK, (block % across) * BLOCK];
    return encodeBlock((y, x) => heightAt(lon + (left + x) / columns, lat + 1 - (top + y) / 3600));
  };
  return { fetchRange, requests };
}
