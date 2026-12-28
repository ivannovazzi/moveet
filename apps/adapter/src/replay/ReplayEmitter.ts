import type { VehicleUpdate } from "../types";
import type { PublishResult } from "../plugins/types";
import { RealismEngine } from "../realism/RealismEngine";
import { mulberry32 } from "../realism/rng";
import { createLogger } from "../utils/logger";

const logger = createLogger("ReplayEmitter");

/** Scheduler granularity for walking virtual time between events (ms). */
const REALISM_TICK_MS = 250;

/**
 * Header line of the simulator's RecordingManager NDJSON (line 1).
 * Only `startTime` is required for emit; the rest is metadata.
 */
export interface RecordingHeader {
  format?: string;
  version?: number;
  /** Absolute ISO of the (historical) recording start. */
  startTime: string;
  vehicleCount?: number;
  generated?: boolean;
  stepMs?: number;
  seed?: number;
  options?: Record<string, unknown>;
  /**
   * Per-vehicle source metadata (vehicleId → metadata, e.g. `{ devices: [...] }`)
   * captured once at generation time. Attached to each emitted update so the
   * sink can fan out to the real GPS device ids.
   */
  vehicleMeta?: Record<string, Record<string, unknown>>;
}

/** A vehicle as carried inside a `vehicle` recording event. */
export interface RecordingVehicle {
  id: string;
  /** Only in the first event of a vehicle, and again when it changes. */
  type?: VehicleUpdate["type"];
  /** `[lat, lon]` — matches VehicleDTO.position. */
  position: [number, number];
  /** Ground speed in km/h. */
  speed: number;
  heading: number;
  /** Metres above sea level. Not in recordings of a map without heights. */
  altitude?: number;
  fleetId?: string;
}

/** One recording event line. Only `type === "vehicle"` is emitted. */
export interface RecordingEvent {
  /** Milliseconds offset from `header.startTime`. */
  timestamp: number;
  type: string;
  data?: { vehicles?: RecordingVehicle[] } & Record<string, unknown>;
}

export interface ReplayEmitterOptions {
  /**
   * Source of NDJSON lines: any async iterable that yields raw lines (e.g. the
   * line-split body of an HTTP response, or a file read stream). The recording
   * does NOT need to live on the adapter's local disk.
   */
  source: AsyncIterable<string>;
  /** Run the recording through the RealismEngine (true) or emit raw (false). */
  realism: boolean;
  /** Deterministic seed for the realism RNG (realism-on only). */
  seed?: number;
  /**
   * Realism config overrides. Merged over the header's `seed` so a fixed seed
   * is reproducible. Ignored when `realism` is false.
   */
  realismConfig?: Record<string, unknown>;
  /**
   * Publish fn — the real sink fan-out (PluginManager.publishToSinks) or a mock
   * in tests. Awaited per batch for backpressure.
   */
  publish: (updates: VehicleUpdate[]) => Promise<PublishResult>;
  /**
   * Optional progress callback, invoked after each emitted `vehicle` event with
   * the count of vehicle events processed so far. Used by the route job to feed
   * `GET /replay/emit/status`.
   */
  onProgress?: (processed: number) => void;
}

/**
 * Map a recording vehicle to the adapter's VehicleUpdate at virtual time `t`.
 *
 * - `position` is `[lat, lon]` → `latitude` / `longitude`.
 * - `speed` is km/h, carried through unchanged (the sinks convert to m/s).
 * - generated vehicles are always ignition/connected on while emitting.
 * - `timestamp` is the virtual (back-dated) time `t` — never `Date.now()`.
 * - `meta` (from the header's `vehicleMeta[v.id]`) carries the real source
 *   metadata (e.g. `{ devices: [...] }`) so the sink fans out to real device ids.
 * - `type` is the one last recorded for this vehicle; see {@link RecordingVehicle}.
 */
function toVehicleUpdate(
  v: RecordingVehicle,
  t: number,
  meta?: Record<string, unknown>,
  type?: VehicleUpdate["type"]
): VehicleUpdate {
  return {
    id: v.id,
    ...(type !== undefined ? { type } : {}),
    latitude: v.position[0],
    longitude: v.position[1],
    speed: v.speed,
    heading: v.heading,
    ...(v.altitude !== undefined ? { altitude: v.altitude } : {}),
    timestamp: t,
    connected: true,
    ...(meta !== undefined ? { metadata: meta } : {}),
  };
}

/**
 * Splits a chunked text source (e.g. an HTTP response body decoded to strings)
 * into individual lines. Accepts either an async iterable of string chunks (any
 * boundaries) or already line-delimited strings — both work.
 */
export async function* toLines(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let buf = "";
  for await (const chunk of chunks) {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      yield buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
    }
  }
  if (buf.length > 0) yield buf;
}

/**
 * Replays a simulator RecordingManager NDJSON stream through the existing sinks,
 * driven by a VIRTUAL clock so every emitted message's timestamp is the
 * (historical) simulation time — `header.startTime + event.timestamp` — never
 * wall-clock. A week of telemetry emits in minutes, bounded only by sink
 * throughput.
 */
export class ReplayEmitter {
  private readonly opts: ReplayEmitterOptions;
  /** Vehicle id to the type last recorded for it. */
  private readonly types = new Map<string, VehicleUpdate["type"]>();
  /** Count of `vehicle` events emitted (for progress reporting). */
  private processed = 0;
  /** What the sinks made of the batches; see {@link deliver}. */
  private readonly delivery = {
    batches: 0,
    failed: 0,
    failedBySink: new Map<string, number>(),
    buffered: 0,
    firstError: "",
  };

  constructor(opts: ReplayEmitterOptions) {
    this.opts = opts;
  }

  get emitted(): number {
    return this.processed;
  }

  /**
   * Publish one batch and keep the outcome. A failed delivery does not stop the
   * replay, because the sinks may recover, but it makes {@link run} fail at the
   * end. A throw is recorded as well: the realism engine only logs it.
   */
  private async deliver(updates: VehicleUpdate[]): Promise<PublishResult> {
    const { delivery } = this;
    delivery.batches++;
    try {
      const result = await this.opts.publish(updates);
      const failed = result.sinks.filter((sink) => !sink.success);
      if (failed.length > 0) delivery.failed++;
      for (const sink of failed) {
        delivery.failedBySink.set(sink.type, (delivery.failedBySink.get(sink.type) ?? 0) + 1);
        delivery.buffered += sink.buffered ?? 0;
        delivery.firstError ||= sink.error ?? "";
      }
      return result;
    } catch (err) {
      delivery.failed++;
      delivery.firstError ||= err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  private assertDelivered(): void {
    const { batches, failed, failedBySink, buffered, firstError } = this.delivery;
    if (failed === 0) return;
    const sinks = Array.from(failedBySink, ([type, count]) => `${type}: ${count}`).join(", ");
    throw new Error(
      `${failed} of ${batches} batches were not fully delivered${sinks && ` (${sinks})`}.` +
        ` First error: ${firstError || "unknown"}` +
        (buffered > 0 ? `. ${buffered} updates are in the outbox for redelivery` : "")
    );
  }

  /**
   * Replay the whole recording. Rejects when the recording cannot be read, or
   * when any sink failed to take part of it.
   */
  async run(): Promise<void> {
    const iterator = toLines(this.opts.source)[Symbol.asyncIterator]();

    // Line 1 is the header.
    let header: RecordingHeader | null = null;
    while (header === null) {
      const next = await iterator.next();
      if (next.done) throw new Error("Recording is empty (no header line)");
      const trimmed = next.value.trim();
      if (!trimmed) continue;
      const obj = JSON.parse(trimmed) as RecordingHeader;
      if (typeof obj.startTime !== "string") {
        throw new Error("Recording header missing startTime");
      }
      header = obj;
    }

    const startMs = Date.parse(header.startTime);
    if (Number.isNaN(startMs)) {
      throw new Error(`Invalid recording header.startTime: ${header.startTime}`);
    }

    if (this.opts.realism) {
      await this.runRealism(header, startMs, iterator);
    } else {
      await this.runRaw(startMs, iterator, header.vehicleMeta);
    }

    this.assertDelivered();
    logger.info({ events: this.processed, realism: this.opts.realism }, "Replay complete");
  }

  /** Parse a line into a `vehicle` event, or null if it is empty / non-vehicle. */
  private parseVehicleEvent(line: string): RecordingEvent | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    const event = JSON.parse(trimmed) as RecordingEvent;
    if (event.type !== "vehicle") return null;
    if (!event.data || !Array.isArray(event.data.vehicles)) return null;
    return event;
  }

  private toUpdates(
    vehicles: RecordingVehicle[],
    t: number,
    vehicleMeta?: RecordingHeader["vehicleMeta"]
  ): VehicleUpdate[] {
    return vehicles.map((v) => {
      if (v.type !== undefined) this.types.set(v.id, v.type);
      return toVehicleUpdate(v, t, vehicleMeta?.[v.id], this.types.get(v.id));
    });
  }

  /** Realism-off: emit each vehicle event straight through, stamped virtual. */
  private async runRaw(
    startMs: number,
    iterator: AsyncIterator<string>,
    vehicleMeta?: Record<string, Record<string, unknown>>
  ): Promise<void> {
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      const event = this.parseVehicleEvent(next.value);
      if (!event) continue;
      const virtual = startMs + event.timestamp;
      const updates = this.toUpdates(event.data!.vehicles!, virtual, vehicleMeta);
      await this.deliver(updates); // await per batch for backpressure
      this.processed++;
      this.opts.onProgress?.(this.processed);
    }
  }

  /** Realism-on: drive the RealismEngine with a virtual clock and manual ticks. */
  private async runRealism(
    header: RecordingHeader,
    startMs: number,
    iterator: AsyncIterator<string>
  ): Promise<void> {
    let virtual = startMs;
    const seed = this.opts.seed ?? header.seed ?? 0;

    const engine = new RealismEngine({
      now: () => virtual, // sim time, never Date.now()
      rng: mulberry32(seed), // deterministic
      autoStart: false, // drive tick() manually; no setInterval
      publish: (updates) => this.deliver(updates),
      config: { seed, ...this.opts.realismConfig },
    });

    let seenAny = false;
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      const event = this.parseVehicleEvent(next.value);
      if (!event) continue;
      const target = startMs + event.timestamp;
      // Walk virtual time toward the event's virtual time in tick-sized steps,
      // emitting any devices whose nextEmitAt falls due along the way.
      while (virtual < target) {
        virtual = Math.min(virtual + REALISM_TICK_MS, target);
        await engine.tick();
      }
      virtual = target;
      await engine.ingest(this.toUpdates(event.data!.vehicles!, virtual, header.vehicleMeta));
      seenAny = true;
      this.processed++;
      this.opts.onProgress?.(this.processed);
    }

    if (seenAny) {
      // Final drain: one more tick so the last ingested positions get emitted.
      await engine.tick();
    }
    engine.stop();
  }
}
