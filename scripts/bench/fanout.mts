/**
 * WebSocket fan-out benchmark: real encoding, real sockets.
 *
 *   npm run bench:fanout -- --counts 1000,5000,10000,50000 --clients 1,10,50
 *
 * Times `ClientFanout.fanoutVehicles` (filtering, delta check, encoding and
 * handing the frame to the socket) with every client connected over loopback.
 * The clients live in a worker thread and only drain, so their cost is not in
 * the numbers. A flush starts once the previous one has left every socket.
 *
 * Options
 *   --counts   fleet sizes                          (1000,5000,10000,50000)
 *   --clients  connected clients                    (1,10,50)
 *   --formats  json,binary                          (json,binary)
 *   --filters  none | shared (all clients use one bbox) | distinct (one each)
 *                                                   (none,shared,distinct)
 *   --flushes  measured flushes per case            (20)
 *   --module   path of another ClientFanout module, to compare revisions
 */
import { once } from "node:events";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import WebSocket, { WebSocketServer } from "ws";
import { BINARY_VEHICLES_PROTOCOL } from "@moveet/shared-types";
import type { ClientFanout as Fanout } from "../../apps/simulator/src/modules/ws/ClientFanout";
import { sleep } from "./chrome.mts";
import { SyntheticFleet } from "./synthetic-fleet.mts";

interface DrainJob {
  port: number;
  clients: number;
  protocol?: string;
}

/** Worker side: open the sockets, count bytes, throw everything away. */
function drain({ port, clients, protocol }: DrainJob): void {
  let bytes = 0;
  for (let i = 0; i < clients; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, protocol ? [protocol] : [], {
      perMessageDeflate: false,
    });
    ws.on("message", (data: Buffer) => {
      bytes += data.length;
    });
  }
  parentPort?.on("message", () => parentPort?.postMessage(bytes));
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: {
      counts: { type: "string", default: "1000,5000,10000,50000" },
      clients: { type: "string", default: "1,10,50" },
      formats: { type: "string", default: "json,binary" },
      filters: { type: "string", default: "none,shared,distinct" },
      flushes: { type: "string", default: "20" },
      module: { type: "string" },
    },
  });
  const path = resolve(
    args.module ??
      resolve(import.meta.dirname, "../../apps/simulator/src/modules/ws/ClientFanout.ts")
  );
  const { ClientFanout } = (await import(path)) as { ClientFanout: typeof Fanout };
  const rows: object[] = [];

  for (const count of args.counts.split(",").map(Number)) {
    for (const clients of args.clients.split(",").map(Number)) {
      for (const format of args.formats.split(",")) {
        for (const filter of args.filters.split(",")) {
          if (clients === 1 && filter !== "none") continue;
          rows.push(await runCase(count, clients, format, filter, Number(args.flushes)));
        }
      }
    }
  }
  console.table(rows);

  async function runCase(
    count: number,
    clients: number,
    format: string,
    filter: string,
    flushes: number
  ) {
    const binary = format === "binary";
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: false });
    await once(wss, "listening");
    const fanout = new ClientFanout(wss, { pingIntervalMs: 0, pongTimeoutMs: 0 });
    const { port } = wss.address() as { port: number };
    const worker = new Worker(new URL(import.meta.url), {
      // `ws` accepts the first protocol offered, so the server needs no handler.
      workerData: {
        port,
        clients,
        protocol: binary ? BINARY_VEHICLES_PROTOCOL : undefined,
      } satisfies DrainJob,
    });
    while (wss.clients.size < clients) await sleep(10);

    const fleet = new SyntheticFleet(count, 9000);
    let i = 0;
    for (const client of wss.clients) {
      fanout.trackClient(client);
      if (filter !== "none") {
        // Two thirds of the city; "distinct" slides it a little per client.
        const nudge = filter === "distinct" ? i * 1e-5 : 0;
        fanout.setClientFilter(client, {
          bbox: { minLat: -1.32 + nudge, maxLat: -1.265 + nudge, minLng: 36.78, maxLng: 36.86 },
        });
      }
      i++;
    }

    const times: number[] = [];
    for (let flush = 0; flush < flushes + 5; flush++) {
      fleet.advance(500);
      const vehicles = fleet.snapshot();
      for (const v of vehicles) fanout.indexVehicle(v.id, v.position[0], v.position[1]);
      const start = performance.now();
      fanout.fanoutVehicles(vehicles);
      const elapsed = performance.now() - start;
      if (flush >= 5) times.push(elapsed); // the first few warm up the JIT
      while ([...wss.clients].some((c) => c.bufferedAmount > 0)) await sleep(1);
    }
    // What has left the server can still be waiting in the kernel, so read the
    // count until it has settled.
    let bytes = -1;
    for (let steady = 0; steady < 3; ) {
      await sleep(100);
      worker.postMessage("bytes");
      const [now] = (await once(worker, "message")) as [number];
      steady = now === bytes ? steady + 1 : 0;
      bytes = now;
    }
    await worker.terminate();
    fanout.stop();
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));

    times.sort((a, b) => a - b);
    return {
      vehicles: count,
      clients,
      format,
      filter,
      medianMs: Number(times[times.length >> 1].toFixed(2)),
      p95Ms: Number(times[Math.floor(times.length * 0.95)].toFixed(2)),
      kbPerClientFlush: Number((bytes / clients / (flushes + 5) / 1000).toFixed(1)),
    };
  }
}

if (isMainThread) {
  await main();
  process.exit(0);
} else {
  drain(workerData as DrainJob);
}
