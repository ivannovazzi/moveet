/**
 * Vehicle encoding benchmark: JSON against fixed binary layouts.
 *
 *   npm run bench:codec -- --counts 1000,5000,10000,50000
 *
 * "columns" is the layout in packages/shared-types/src/vehicleFrame.ts, "rows"
 * the same 20 bytes per vehicle written record by record through a DataView.
 * Decoding is measured to the point where every number has been read, which is
 * what a map needs. "worker" adds the round trip of handing the received buffer
 * to a decoding thread and getting it back, with transfer rather than a copy.
 */
import { once } from "node:events";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import type { VehicleDTO } from "@moveet/shared-types";
import { decodeVehicleFrame, encodeVehicleFrame } from "@moveet/shared-types";
import { SyntheticFleet } from "./synthetic-fleet.mts";

const HEADER = 16;
const RECORD = 20;

function encodeRows(vehicles: VehicleDTO[]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(HEADER + vehicles.length * RECORD));
  let at = HEADER;
  vehicles.forEach((v, i) => {
    view.setUint32(at, i, true);
    view.setInt32(at + 4, Math.round(v.position[0] * 1e7), true);
    view.setInt32(at + 8, Math.round(v.position[1] * 1e7), true);
    view.setFloat32(at + 12, v.etaSeconds ?? Number.NaN, true);
    view.setUint16(at + 16, Math.round(v.speed * 100), true);
    view.setUint16(at + 18, Math.round(v.heading * 100), true);
    at += RECORD;
  });
  return view.buffer;
}

function readRows(buffer: ArrayBuffer): number {
  const view = new DataView(buffer);
  let sum = 0;
  for (let at = HEADER; at < buffer.byteLength; at += RECORD) {
    sum += view.getUint32(at, true) + view.getInt32(at + 4, true) + view.getInt32(at + 8, true);
    sum += view.getFloat32(at + 12, true) || 0;
    sum += view.getUint16(at + 16, true) + view.getUint16(at + 18, true);
  }
  return sum;
}

function readColumns(buffer: ArrayBuffer): number {
  const f = decodeVehicleFrame(buffer);
  if (!f) throw new Error("not a frame");
  let sum = 0;
  for (let i = 0; i < f.count; i++) {
    sum += f.handles[i] + f.lat[i] + f.lng[i] + (f.eta[i] || 0) + f.speed[i] + f.heading[i];
  }
  return sum;
}

function readJson(text: string): number {
  let sum = 0;
  for (const v of (JSON.parse(text) as { data: VehicleDTO[] }).data) {
    sum += v.position[0] + v.position[1] + (v.etaSeconds ?? 0) + v.speed + v.heading;
  }
  return sum;
}

let sink = 0;

async function median(run: () => unknown, rounds = 60): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < rounds + 20; i++) {
    const start = performance.now();
    const result = run();
    if (result instanceof Promise) await result;
    const elapsed = performance.now() - start;
    if (typeof result === "number") sink += result;
    if (i >= 20) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  return Number(times[rounds >> 1].toFixed(3));
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: { counts: { type: "string", default: "1000,5000,10000,50000" } },
  });
  const worker = new Worker(new URL(import.meta.url));
  const rows: object[] = [];
  for (const count of args.counts.split(",").map(Number)) {
    const vehicles = new SyntheticFleet(count, 9000).snapshot();
    const handles = vehicles.map((_, i) => i);
    const definitions = vehicles.map((v, handle) => ({
      handle,
      id: v.id,
      name: v.name,
      type: v.type,
      fleetId: v.fleetId,
    }));
    const toJson = () => JSON.stringify({ type: "vehicles", data: vehicles });
    const toColumns = () => encodeVehicleFrame(1, vehicles, handles, []);

    const json = toJson();
    const columns = toColumns().buffer;
    const record = encodeRows(vehicles);
    rows.push(
      {
        vehicles: count,
        layout: "json",
        kb: Buffer.byteLength(json) / 1000,
        encodeMs: await median(toJson),
        decodeMs: await median(() => readJson(json)),
      },
      {
        vehicles: count,
        layout: "rows",
        kb: record.byteLength / 1000,
        encodeMs: await median(() => encodeRows(vehicles)),
        decodeMs: await median(() => readRows(record)),
      },
      {
        vehicles: count,
        layout: "columns",
        kb: columns.byteLength / 1000,
        encodeMs: await median(toColumns),
        decodeMs: await median(() => readColumns(columns)),
      },
      {
        vehicles: count,
        layout: "columns, worker",
        kb: columns.byteLength / 1000,
        decodeMs: await median(async () => {
          const copy = columns.slice(0);
          worker.postMessage(copy, [copy]);
          await once(worker, "message");
        }),
      },
      {
        vehicles: count,
        layout: "columns, first frame",
        kb: encodeVehicleFrame(1, vehicles, handles, definitions).byteLength / 1000,
        encodeMs: await median(() => encodeVehicleFrame(1, vehicles, handles, definitions)),
      }
    );
  }
  console.table(rows);
  if (Number.isNaN(sink)) throw new Error("a decoder read garbage");
}

if (isMainThread) {
  await main();
  process.exit(0);
} else {
  parentPort?.on("message", (buffer: ArrayBuffer) => {
    readColumns(buffer);
    parentPort?.postMessage(buffer, [buffer]);
  });
}
