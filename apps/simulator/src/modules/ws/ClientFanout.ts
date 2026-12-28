import type { WebSocketServer, WebSocket } from "ws";
import type { VehicleDTO, SubscribeFilter } from "../../types";
import {
  BINARY_VEHICLES_PROTOCOL,
  encodeVehicleFrame,
  isSilentDevice,
  STANDING_REASONS,
  type VehicleDefinition,
  type WsDataMessageType,
  type WsMessageMap,
} from "@moveet/shared-types";
import { WS_BROADCASTER } from "../../constants";
import { recordWsDroppedFlush, recordWsBackpressureDisconnect } from "../../metrics";
import logger from "../../utils/logger";
import { withoutEdges } from "../../utils/serializer";
import { Following, NO_ALTITUDE, SentState } from "./SentState";
import type { VehicleStep } from "./vehicleStep";
import { VehicleHandles } from "./VehicleHandles";

/**
 * WebSocket readyState constants.
 * We define our own enum to avoid importing the ws module's OPEN constant
 * which varies by environment.
 */
const WebSocketReadyState = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

/** How a serialized `signals` message starts. */
const SIGNALS_FRAME = '{"type":"signals"';

/** What a message is to clients that declined route edges; undefined when that is the same. */
function withoutRouteEdges<K extends WsDataMessageType>(type: K, data: WsMessageMap[K]) {
  switch (type) {
    case "direction":
      return withoutEdges(data as WsMessageMap["direction"]);
    case "reset": {
      const reset = data as WsMessageMap["reset"];
      return { ...reset, directions: reset.directions.map(withoutEdges) };
    }
    case "vehicle:rerouted": {
      const { vehicleId, incidentId } = data as WsMessageMap["vehicle:rerouted"];
      return { vehicleId, incidentId };
    }
    default:
      return undefined;
  }
}

/**
 * Per-client tracking state for backpressure, delta updates, and heartbeat.
 */
interface ClientState {
  /** What this client was last sent; absent until its first batch. */
  sent?: SentState;
  /** Number of consecutive flushes this client was skipped due to backpressure. */
  droppedFlushes: number;
  /** Timestamp (ms) of the last pong received from this client. */
  lastPong: number;
  /** Timestamp (ms) of the last ping sent to this client. 0 means no ping sent yet. */
  lastPingSent: number;
  /** Optional subscribe filter. When set, only matching vehicles are sent. */
  filter?: SubscribeFilter;
  /** Equal for clients whose filters select the same vehicles. */
  filterKey: string;
}

/** Clients that want the same vehicles in the same encoding. */
interface Audience {
  clients: WebSocket[];
  binary: boolean;
  filter?: SubscribeFilter;
}

/** One flush: the vehicles plus the columns every audience filters on. */
interface Batch {
  vehicles: VehicleDTO[];
  /** How they got there; undefined when the source does not say. */
  step?: VehicleStep;
  handles: Uint32Array;
  lat: Float64Array;
  lng: Float64Array;
  /**
   * `JSON.stringify` of each vehicle, filled in as audiences need them. Only
   * present when several JSON audiences overlap; for a single one, serializing
   * the whole message at once is faster.
   */
  json?: string[];
}

/** What of a batch goes to one audience. */
interface Selection {
  /** Indexes of the vehicles to send. */
  selected: number[];
  /** Places in `selected` of those the client cannot have seen drive there. */
  jumps: number[];
  /** Handles of the vehicles the client no longer gets every move of. */
  gone: number[];
  /** Indexes of vehicles outside the bbox whose turn it is, for `SubscribeFilter.outside`. */
  outside: number[];
}

const METERS_PER_DEGREE = 111_320;
/** Sideways moves smaller than this wait: offsets come in steps of 0.1 m. */
const LANE_DELTA_M = 0.15;

function standingCode({ standing }: VehicleDTO): number {
  return standing ? STANDING_REASONS.indexOf(standing) + 1 : 0;
}

/** Altitude as binary clients are told it, see `VehicleFrameTail.altitudes`. */
function altitudeCode({ altitude }: VehicleDTO): number {
  return altitude === undefined ? NO_ALTITUDE : Math.round(altitude);
}

/** Whether several audiences take JSON, and can share what is serialized. */
function shareJson(audiences: Iterable<Audience>): boolean {
  return [...audiences].filter((audience) => !audience.binary).length > 1;
}

export interface ClientFanoutOptions {
  /** Interval between ping frames in milliseconds. 0 disables the heartbeat. */
  pingIntervalMs: number;
  /** Time to wait for pong before closing the connection (ms). */
  pongTimeoutMs: number;
}

/**
 * The valuable, already-built per-client fan-out engine, extracted so the
 * in-process broadcaster AND the standalone WS gateway share one
 * implementation instead of copy-pasting it.
 *
 * Owns everything that scales with clients and vehicles: per-client delta
 * filtering, bbox/subscribe filtering, backpressure (64KB buffer cap,
 * disconnect after too many dropped flushes), encoding (JSON, or binary frames
 * for clients that negotiated them), and the ping/pong heartbeat.
 *
 * Clients with the same filter and encoding are served together: the batch is
 * filtered and encoded once and every one of them is handed the same buffer.
 *
 * It does NOT own the flush timer or the inbound message buffer - that stays
 * with the caller (the broadcaster batches at 10Hz; the gateway pushes each
 * batch it receives off the bus). The caller hands it the already-deduplicated
 * vehicle array via {@link fanoutVehicles}.
 */
export class ClientFanout {
  private readonly wss: WebSocketServer;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly clientStates: WeakMap<WebSocket, ClientState> = new WeakMap();
  private readonly handles = new VehicleHandles();
  /** Every vehicle's last update by handle, for clients that begin to look at it. */
  private latest: (VehicleDTO | undefined)[] = [];
  /** The update before a vehicle's last one, and the turn that took its place. By handle, too. */
  private before: (VehicleDTO | undefined)[] = [];
  private updatedIn: number[] = [];
  /** The last step in which simulated time passed. */
  private lastMove: VehicleStep | undefined;
  private lastStep: VehicleStep | undefined;
  private turn = 0;
  private readonly trackedVehicles = new Set<string>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(wss: WebSocketServer, options: ClientFanoutOptions) {
    this.wss = wss;
    this.pingIntervalMs = options.pingIntervalMs;
    this.pongTimeoutMs = options.pongTimeoutMs;
  }

  /** Starts the ping/pong heartbeat timer (no-op when pingIntervalMs is 0). */
  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    if (this.pingIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.heartbeat(), this.pingIntervalMs);
    }
  }

  /** Stops the heartbeat timer and forgets every vehicle. */
  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearIndex();
  }

  /** Registers a client for heartbeat tracking. Call this when a client connects. */
  trackClient(client: WebSocket): void {
    const state = this.getClientState(client);
    state.lastPong = Date.now();
    client.on("pong", () => {
      const s = this.clientStates.get(client);
      if (s) {
        s.lastPong = Date.now();
      }
    });
  }

  /**
   * Notes that a vehicle exists. Its position is not needed: bbox filters are
   * tested against the batch itself, which is cheaper than keeping a grid of
   * every vehicle current (see scripts/bench/fanout.mts).
   */
  indexVehicle(id: string, _lat: number, _lng: number): void {
    this.trackedVehicles.add(id);
  }

  /** Notes that a vehicle is gone. */
  removeVehicle(vehicleId: string): void {
    this.trackedVehicles.delete(vehicleId);
    const handle = this.handles.of(vehicleId);
    if (handle !== undefined) this.latest[handle] = undefined;
  }

  /**
   * Forgets every vehicle (e.g. on simulation reset). Clients are sent the new
   * roster from scratch, and binary clients a new epoch with it.
   */
  clearIndex(): void {
    this.trackedVehicles.clear();
    this.latest = [];
    this.before = [];
    this.updatedIn = [];
    this.lastMove = undefined;
    this.handles.reset();
  }

  /**
   * Sets or clears a subscribe filter for a specific client.
   * Passing null removes the filter (client receives all vehicle updates).
   *
   * The client is told at once where the vehicles are that the new filter lets
   * in. Waiting for their next move would leave part of a panned map standing
   * still, and a vehicle that stands nowhere at all.
   */
  setClientFilter(client: WebSocket, filter: SubscribeFilter | null): void {
    const state = this.getClientState(client);
    const before = state.filterKey;
    state.filter = filter ?? undefined;
    // These pick messages, not vehicles, so they must not split an audience.
    const { signals: _signals, routeEdges: _routeEdges, ...vehicleFilter } = filter ?? {};
    const key = JSON.stringify(vehicleFilter);
    state.filterKey = key === "{}" ? "" : key;
    if (state.filterKey !== before) this.catchUp(client, state);
  }

  /**
   * Clients draw a step behind what they are told. So a vehicle that comes into
   * view is told of twice, where it was before the last step and what it did in
   * it, or it would stand still until the client got to the end of the step.
   */
  private catchUp(client: WebSocket, state: ClientState): void {
    if (state.sent?.epoch !== this.handles.epoch || this.latest.length === 0) return;
    if (client.readyState !== WebSocketReadyState.OPEN) return;
    if (client.bufferedAmount > WS_BROADCASTER.BACKPRESSURE_THRESHOLD) return;
    const audience = {
      clients: [client],
      binary: client.protocol === BINARY_VEHICLES_PROTOCOL,
      filter: state.filter,
    };
    const step = this.lastMove;
    const vehicles = this.wholeFleet();
    if (step && audience.binary) {
      const { sent } = state;
      const start = { at: step.from, from: step.from, simMs: 0, paths: new Map() };
      const unfollowed: VehicleDTO[] = [];
      this.latest.forEach((vehicle, handle) => {
        if (!vehicle || sent.following[handle] === Following.Yes) return;
        const moved = this.updatedIn[handle] === this.turn;
        unfollowed.push((moved ? this.before[handle] : undefined) ?? vehicle);
      });
      const inside = { ...audience, filter: { ...state.filter, outside: false } };
      const batch = this.prepareBatch(unfollowed, start);
      this.deliver(batch, inside, this.commonState([client]));
    }
    const batch = this.prepareBatch(vehicles, step);
    this.deliver(batch, audience, this.commonState([client]));
  }

  /**
   * Sends a non-vehicle message immediately to all connected clients.
   * Typed against the shared WS contract: `type` and `data` must agree.
   */
  broadcast<K extends WsDataMessageType>(type: K, data: WsMessageMap[K]): void {
    if (this.wss.clients.size === 0) return;
    const declined = [...this.wss.clients].filter((client) => this.declinesRouteEdges(client));
    const lean = declined.length > 0 ? withoutRouteEdges(type, data) : undefined;
    if (!lean) {
      this.broadcastRaw(JSON.stringify({ type, data }));
      return;
    }
    const message = JSON.stringify({ type, data: lean });
    for (const client of declined) {
      if (client.readyState === WebSocketReadyState.OPEN) this.safeSend(client, message);
    }
    if (declined.length === this.wss.clients.size) return;
    const full = JSON.stringify({ type, data });
    for (const client of this.wss.clients) {
      if (this.declinesRouteEdges(client)) continue;
      if (client.readyState === WebSocketReadyState.OPEN) this.safeSend(client, full);
    }
  }

  private declinesRouteEdges(client: WebSocket): boolean {
    return this.clientStates.get(client)?.filter?.routeEdges === false;
  }

  /**
   * Sends an already-serialized `{type,data}` JSON string to all open clients.
   * Used by the gateway to forward control/non-vehicle frames it reads off the
   * bus without re-parsing them.
   */
  broadcastRaw(message: string): void {
    // Only for clients that asked. Read off the frame itself, so it holds for
    // the ones the gateway forwards too.
    const optIn = message.startsWith(SIGNALS_FRAME);
    for (const client of this.wss.clients) {
      if (optIn && !this.clientStates.get(client)?.filter?.signals) continue;
      if (client.readyState === WebSocketReadyState.OPEN) {
        this.safeSend(client, message);
      }
    }
  }

  /**
   * Sends a non-vehicle message immediately to a single client.
   * Typed against the shared WS contract: `type` and `data` must agree.
   */
  sendTo<K extends WsDataMessageType>(client: WebSocket, type: K, data: WsMessageMap[K]): void {
    if (client.readyState === WebSocketReadyState.OPEN) {
      this.safeSend(client, JSON.stringify({ type, data }));
    }
  }

  /**
   * Fans a batch of (already deduplicated) vehicle updates out to every open
   * client: backpressure per client, then filtering, delta check and encoding
   * once per audience. This is the hot path.
   */
  fanoutVehicles(vehicles: VehicleDTO[], step?: VehicleStep): void {
    if (vehicles.length === 0) return;
    const batch = this.prepareBatch(vehicles, step);
    this.remember(batch);

    const audiences = new Map<string, Audience>();
    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocketReadyState.OPEN) continue;
      const state = this.getClientState(client);
      if (this.isBackpressured(client, state)) continue;

      const binary = client.protocol === BINARY_VEHICLES_PROTOCOL;
      const key = `${binary ? "binary" : "json"}:${state.filterKey}`;
      const audience = audiences.get(key);
      if (audience) audience.clients.push(client);
      else audiences.set(key, { clients: [client], binary, filter: state.filter });
    }
    if (audiences.size === 0) {
      this.lastStep = step;
      return;
    }

    if (shareJson(audiences.values())) batch.json = [];
    let everything: Batch | undefined;
    for (const audience of audiences.values()) {
      // A client that has had nothing yet needs everything; the others only
      // what changed. From the next flush on they are served together.
      const [fresh, known] = [[], []] as [WebSocket[], WebSocket[]];
      for (const client of audience.clients) {
        const sent = this.getClientState(client).sent;
        (sent?.epoch === this.handles.epoch ? known : fresh).push(client);
      }
      if (fresh.length > 0) {
        if (!everything) {
          everything = this.prepareBatch(this.wholeFleet(), step);
          if (batch.json) everything.json = [];
        }
        this.deliver(
          everything,
          { ...audience, clients: fresh },
          new SentState(this.handles.epoch)
        );
      }
      if (known.length > 0) {
        this.deliver(batch, { ...audience, clients: known }, this.commonState(known));
      }
    }
    this.lastStep = step;
  }

  /** Number of currently connected clients. */
  get clientCount(): number {
    return this.wss.clients.size;
  }

  /** Number of vehicles the fan-out knows of. */
  get indexedVehicleCount(): number {
    return this.trackedVehicles.size;
  }

  /**
   * Sends a message to a client, swallowing send errors so one failing
   * socket cannot abort iteration over the remaining clients.
   * Returns true if the send did not throw.
   */
  private safeSend(client: WebSocket, message: string | Uint8Array, asText = false): boolean {
    try {
      // Bytes go out as a binary frame unless told that they are JSON text.
      if (asText) client.send(message, { binary: false });
      else client.send(message);
      return true;
    } catch (error) {
      logger.warn(`WebSocket send failed: ${error}`);
      return false;
    }
  }

  /** Returns or initializes the per-client tracking state. */
  private getClientState(client: WebSocket): ClientState {
    let state = this.clientStates.get(client);
    if (!state) {
      state = {
        droppedFlushes: 0,
        lastPong: 0,
        lastPingSent: 0,
        filterKey: "",
      };
      this.clientStates.set(client, state);
    }
    return state;
  }

  /** Skips a client that is not keeping up, and lets go of it in the end. */
  private isBackpressured(client: WebSocket, state: ClientState): boolean {
    if (client.bufferedAmount > WS_BROADCASTER.BACKPRESSURE_THRESHOLD) {
      state.droppedFlushes++;
      recordWsDroppedFlush();
      if (state.droppedFlushes > WS_BROADCASTER.MAX_DROPPED_FLUSHES) {
        recordWsBackpressureDisconnect();
        client.close();
      }
      return true;
    }
    return false;
  }

  private wholeFleet(): VehicleDTO[] {
    return this.latest.filter((vehicle) => vehicle !== undefined);
  }

  private remember({ vehicles, handles, step }: Batch): void {
    // What comes between two steps is a few vehicles, not a round of them all.
    const isRound = !step || step.simMs > 0;
    if (isRound) {
      this.turn++;
      this.lastMove = step;
    }
    for (let i = 0; i < vehicles.length; i++) {
      const handle = handles[i];
      if (isRound) {
        this.before[handle] = this.latest[handle];
        this.updatedIn[handle] = this.turn;
      }
      this.latest[handle] = vehicles[i];
    }
  }

  private prepareBatch(vehicles: VehicleDTO[], step?: VehicleStep): Batch {
    const batch: Batch = {
      vehicles,
      step,
      handles: new Uint32Array(vehicles.length),
      lat: new Float64Array(vehicles.length),
      lng: new Float64Array(vehicles.length),
    };
    vehicles.forEach((v, i) => {
      batch.handles[i] = this.handles.resolve(v);
      batch.lat[i] = v.position[0];
      batch.lng[i] = v.position[1];
    });
    return batch;
  }

  /**
   * One state that holds for all of `clients` and that nobody else holds.
   * Clients of one audience can know different things: one joined later, or
   * missed a flush. What they disagree on is treated as unsent, which brings
   * them back together with the next update of the vehicles concerned.
   */
  private commonState(clients: WebSocket[]): SentState {
    const distinct = new Set(clients.map((client) => this.getClientState(client).sent!));
    let common: SentState | undefined;
    for (const sent of distinct) {
      if (common) common.intersect(sent);
      else common = distinct.size === 1 && sent.holders === clients.length ? sent : sent.clone();
    }
    return common!;
  }

  private hold(client: WebSocket, sent: SentState): void {
    const state = this.getClientState(client);
    if (state.sent === sent) return;
    if (state.sent) state.sent.holders--;
    state.sent = sent;
    sent.holders++;
  }

  /** Filter and encode the batch once, then send it to the whole audience. */
  private deliver(batch: Batch, audience: Audience, sent: SentState): void {
    sent.reserve(this.handles.size);
    const selection = this.select(batch, audience, sent);
    const { selected, outside } = selection;
    if (selected.length + outside.length + selection.gone.length === 0) {
      sent.at = batch.step?.at ?? 0;
      for (const client of audience.clients) this.hold(client, sent);
      return;
    }

    const { clients, binary } = audience;
    const payload = binary
      ? this.encodeBinary(batch, selection, sent)
      : this.encodeJson(batch, [...selected, ...outside], clients.length > 1);
    // Guard each send so one failing socket cannot abort the flush for the
    // others. A client whose send failed keeps the state from before it, so
    // the vehicles are sent again once the socket recovers (or is closed).
    const failed: WebSocket[] = [];
    for (const client of clients) {
      const ok = this.safeSend(client, payload, !binary && typeof payload !== "string");
      if (ok) this.getClientState(client).droppedFlushes = 0;
      else failed.push(client);
    }
    if (failed.length > 0) {
      const before = sent.clone();
      for (const handle of selection.gone) before.following[handle] = Following.Unknown;
      for (const client of failed) this.hold(client, before);
    }

    for (const i of selected) sent.following[batch.handles[i]] = Following.Yes;
    for (const i of [...selected, ...outside]) {
      const handle = batch.handles[i];
      sent.lat[handle] = batch.lat[i];
      sent.lng[handle] = batch.lng[i];
      sent.speed[handle] = batch.vehicles[i].speed;
      const { laneOffset } = batch.vehicles[i];
      sent.east[handle] = laneOffset?.[0] ?? 0;
      sent.north[handle] = laneOffset?.[1] ?? 0;
      sent.standing[handle] = standingCode(batch.vehicles[i]);
      sent.silent[handle] = isSilentDevice(batch.vehicles[i].faults) ? 1 : 0;
      if (binary) {
        sent.revision[handle] = this.handles.revision(handle);
        sent.altitude[handle] = altitudeCode(batch.vehicles[i]);
      }
    }
    if (binary) {
      for (const handle of selection.gone) sent.revision[handle] = this.handles.revision(handle);
    }
    sent.at = batch.step?.at ?? 0;
    for (const client of clients) {
      if (!failed.includes(client)) this.hold(client, sent);
    }
  }

  /**
   * The vehicles that pass the filter and moved, changed speed, stand for another
   * reason, or whose device went silent or came back, since they were last sent. One that is not sent is
   * therefore one that stands still, and clients draw it as such: the thresholds
   * must stay too small to see.
   *
   * Vehicles outside the bbox take turns when the client asked for them. One
   * that stops or sets off does not wait for its turn, as it may be the last
   * that is heard of it.
   */
  private select(batch: Batch, { filter, binary }: Audience, sent: SentState): Selection {
    const { vehicles, handles, lat, lng } = batch;
    const threshold = WS_BROADCASTER.STANDING_DELTA_THRESHOLD;
    const reach = this.drivableMeters(batch.step, sent);
    const bbox = filter?.bbox;
    const fleetIds = filter?.fleetIds?.length ? filter.fleetIds : undefined;
    const vehicleTypes = filter?.vehicleTypes?.length ? filter.vehicleTypes : undefined;
    const selected: number[] = [];
    const jumps: number[] = [];
    const gone: number[] = [];
    const outside: number[] = [];
    for (let i = 0; i < vehicles.length; i++) {
      const handle = handles[i];
      const { id, fleetId, type, speed, laneOffset, faults } = vehicles[i];
      const isWanted =
        (!fleetIds || (fleetId !== undefined && fleetIds.includes(fleetId))) &&
        (!vehicleTypes || vehicleTypes.includes(type));
      const isInside =
        !bbox ||
        id === filter?.follow ||
        (lat[i] >= bbox.minLat &&
          lat[i] <= bbox.maxLat &&
          lng[i] >= bbox.minLng &&
          lng[i] <= bbox.maxLng);
      const isFollowed = sent.following[handle] === Following.Yes;
      const dLat = Math.abs(lat[i] - sent.lat[handle]);
      const dLng = Math.abs(lng[i] - sent.lng[handle]);
      const isSilenceNew = isSilentDevice(faults) !== (sent.silent[handle] === 1);
      const isUnchanged =
        !isSilenceNew &&
        standingCode(vehicles[i]) === sent.standing[handle] &&
        dLat < threshold &&
        dLng < threshold &&
        Math.abs(speed - sent.speed[handle]) < WS_BROADCASTER.SPEED_DELTA_THRESHOLD &&
        Math.abs((laneOffset?.[0] ?? 0) - sent.east[handle]) < LANE_DELTA_M &&
        Math.abs((laneOffset?.[1] ?? 0) - sent.north[handle]) < LANE_DELTA_M;

      if (!isWanted || !isInside) {
        if (sent.following[handle] !== Following.No) {
          sent.following[handle] = Following.No;
          if (binary) gone.push(handle);
        }
        const isTurn =
          handle % WS_BROADCASTER.OUTSIDE_TURNS === this.turn % WS_BROADCASTER.OUTSIDE_TURNS ||
          (speed === 0) !== (sent.speed[handle] === 0) ||
          isSilenceNew;
        if (isWanted && filter?.outside && isTurn && !isUnchanged) outside.push(i);
        continue;
      }
      if (isFollowed && isUnchanged) continue;
      // Of a followed vehicle whose position is not agreed on (NaN), nothing is
      // known that speaks against it having driven here.
      if (
        !isFollowed ||
        Math.max(dLat, dLng * Math.cos((lat[i] * Math.PI) / 180)) * METERS_PER_DEGREE > reach
      ) {
        jumps.push(selected.length);
      }
      selected.push(i);
    }
    return { selected, jumps, gone, outside };
  }

  /** Further than this no vehicle can have driven since the batch `sent` stands for. */
  private drivableMeters(step: VehicleStep | undefined, sent: SentState): number {
    if (!step) return Number.POSITIVE_INFINITY;
    const span = step.at - step.from;
    const missed = span > 0 ? (step.at - this.lastSentAt(step, sent)) / span : 1;
    return (
      WS_BROADCASTER.JUMP_MIN_METERS +
      (WS_BROADCASTER.JUMP_SPEED_MPS * step.simMs * Math.max(1, missed)) / 1000
    );
  }

  /** When the vehicles set off from what the holders of `sent` were last told. */
  private lastSentAt(step: VehicleStep, sent: SentState): number {
    const isCurrent = sent.at === 0 || sent.at === this.lastStep?.at;
    return isCurrent ? step.from : Math.min(step.from, sent.at);
  }

  private encodeJson(batch: Batch, selected: number[], shared: boolean): string | Uint8Array {
    const { vehicles, json } = batch;
    let message: string;
    if (json) {
      let data = "";
      for (const i of selected) {
        json[i] ??= JSON.stringify(vehicles[i]);
        data += data ? `,${json[i]}` : json[i];
      }
      message = `{"type":"vehicles","data":[${data}]}`;
    } else {
      message = JSON.stringify({ type: "vehicles", data: selected.map((i) => vehicles[i]) });
    }
    // Converted to UTF-8 here, or `ws` would do it again for every client.
    return shared ? Buffer.from(message) : message;
  }

  private encodeBinary(batch: Batch, selection: Selection, sent: SentState): Uint8Array {
    const { selected, jumps, gone, outside } = selection;
    const { step } = batch;
    const definitions: VehicleDefinition[] = [];
    const define = (handle: number) => {
      if (sent.revision[handle] !== this.handles.revision(handle)) {
        definitions.push(this.handles.definition(handle));
      }
      return handle;
    };
    const sending = [...selected, ...outside];
    const handles = sending.map((i) => define(batch.handles[i]));
    for (const handle of gone) define(handle);
    const vehicles = sending.map((i) => batch.vehicles[i]);
    return encodeVehicleFrame(this.handles.epoch, vehicles, handles, definitions, {
      times: step && { at: step.at, from: this.lastSentAt(step, sent) },
      paths:
        step && step.paths.size > 0
          ? selected.map((i) => step.paths.get(batch.vehicles[i].id))
          : undefined,
      jumps,
      altitudes: vehicles.map((vehicle, i) => {
        const altitude = altitudeCode(vehicle);
        if (altitude === sent.altitude[handles[i]]) return undefined;
        return altitude === NO_ALTITUDE ? null : altitude;
      }),
      gone,
      outside: outside.length,
    });
  }

  /**
   * Sends a ping to every connected client and terminates those that have not
   * responded with a pong since the last ping within the configured timeout.
   */
  private heartbeat(): void {
    const now = Date.now();

    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocketReadyState.OPEN) continue;

      const state = this.getClientState(client);

      // If we never tracked this client via trackClient(), initialize lastPong now
      // so the client is not immediately considered unresponsive.
      if (state.lastPong === 0) {
        state.lastPong = now;
      }

      // Check if a previously sent ping went unanswered past the timeout
      if (
        state.lastPingSent > 0 &&
        state.lastPong < state.lastPingSent &&
        now - state.lastPingSent >= this.pongTimeoutMs
      ) {
        client.terminate();
        continue;
      }

      // Send a new ping and record when we sent it
      client.ping();
      state.lastPingSent = now;
    }
  }
}
