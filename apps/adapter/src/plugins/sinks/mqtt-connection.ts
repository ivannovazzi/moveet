import { connect, type IClientOptions, type IClientPublishOptions, type MqttClient } from "mqtt";

/** One message to publish. */
export interface MqttMessage {
  topic: string;
  payload: string;
  options: IClientPublishOptions;
}

export interface MqttConnectionOptions {
  client: IClientOptions;
  /** Bound on TCP + TLS + CONNACK + the `announce` message (ms). */
  timeoutMs: number;
  /** Unacknowledged messages allowed at once. */
  maxInflight: number;
  /** Published first; the connection only counts as open once it is accepted. */
  announce?: MqttMessage;
  /** Cancels an attempt that is still in progress. */
  signal?: AbortSignal;
}

interface Job extends MqttMessage {
  resolve: () => void;
  reject: (error: Error) => void;
}

/** Text for an error whose message may be empty (Node's AggregateError is). */
export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.message || String((err as NodeJS.ErrnoException).code ?? err.name);
}

/**
 * One MQTT network connection, from CONNECT to its end. It never reconnects: the
 * sink opens a new one instead.
 *
 * That is deliberate. mqtt.js can reconnect by itself, but it then keeps every
 * unacknowledged QoS 1/2 message in a store without a bound and sends them again
 * later, after this sink has already reported them as failed. Here the messages
 * live and die with the connection: when it ends, each pending publish is
 * rejected once and nothing is sent afterwards, so retrying stays the job of the
 * adapter's outbox.
 */
export class MqttConnection {
  /** Settles with the reason once the connection has ended, for any cause. */
  readonly lost: Promise<string>;

  private lostReason: string | null = null;
  private resolveLost: (reason: string) => void = () => {};
  private lastError: string | null = null;
  private queue: Job[] = [];
  private readonly inflight = new Set<Job>();
  private idleWaiters: Array<() => void> = [];
  private pumping = false;
  private window: number;
  private pinging: Promise<void> | null = null;

  static async open(options: MqttConnectionOptions): Promise<MqttConnection> {
    const connection = new MqttConnection(connect(options.client), options.maxInflight);
    const timer = setTimeout(
      () => connection.drop(`no answer from the broker within ${options.timeoutMs}ms`),
      options.timeoutMs
    );
    const cancel = () => connection.drop("connection attempt cancelled");
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) cancel();
    try {
      await connection.accepted();
      if (options.announce) await connection.publish(options.announce);
      return connection;
    } catch (err) {
      connection.drop(errorText(err));
      throw err;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
  }

  private constructor(
    private readonly client: MqttClient,
    maxInflight: number
  ) {
    this.window = maxInflight;
    this.lost = new Promise((resolve) => {
      this.resolveLost = resolve;
    });
    const remember = (err: unknown) => {
      this.lastError = errorText(err);
    };
    client.on("error", remember);
    // mqtt.js only forwards stream errors that carry a code.
    client.stream.on("error", remember);
    client.on("disconnect", (packet) => {
      this.lastError = `the broker ended the connection (reason code ${packet.reasonCode ?? 0})`;
    });
    client.on("close", () => this.drop(this.lastError ?? "the connection was closed"));
  }

  private accepted(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.client.once("connect", () => {
        // An MQTT 5 broker says how many unacknowledged messages it accepts and
        // disconnects a client that sends more; mqtt.js does not enforce it.
        const limit = this.client.serverProperties?.receiveMaximum;
        if (limit) this.window = Math.min(this.window, limit);
        resolve();
      });
      void this.lost.then((reason) => reject(new Error(reason)));
    });
  }

  /**
   * Publish one message. Resolves when the broker has accepted it (QoS 1/2) or
   * when it was handed to the socket (QoS 0). Rejects when the broker refuses it
   * or the connection ends first. Messages start in call order.
   */
  publish(message: MqttMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.lostReason) {
        reject(new Error(this.lostReason));
        return;
      }
      this.queue.push({ ...message, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    // QoS 0 callbacks run synchronously; looping instead of recursing keeps a
    // large batch from exhausting the stack.
    if (this.pumping) return;
    this.pumping = true;
    while (!this.lostReason && this.queue.length > 0 && this.inflight.size < this.window) {
      const job = this.queue.shift()!;
      this.inflight.add(job);
      this.client.publish(job.topic, job.payload, job.options, (err) => {
        if (!this.inflight.delete(job)) return; // already settled by drop()
        if (err) job.reject(new Error(errorText(err)));
        else job.resolve();
        this.pump();
      });
    }
    this.pumping = false;
    if (this.inflight.size === 0 && this.queue.length === 0) {
      for (const wake of this.idleWaiters.splice(0)) wake();
    }
  }

  /** Round-trip a PINGREQ, which also detects a half-open connection. */
  ping(timeoutMs: number): Promise<void> {
    this.pinging ??= new Promise<void>((resolve, reject) => {
      if (this.lostReason) {
        reject(new Error(this.lostReason));
        return;
      }
      const onPacket = (packet: { cmd?: string }) => {
        if (packet.cmd === "pingresp") finish();
      };
      const timer = setTimeout(
        () => finish(new Error(`no ping response within ${timeoutMs}ms`)),
        timeoutMs
      );
      const finish = (err?: Error) => {
        clearTimeout(timer);
        this.client.off("packetreceive", onPacket);
        if (err) reject(err);
        else resolve();
      };
      this.client.on("packetreceive", onPacket);
      void this.lost.then((reason) => finish(new Error(reason)));
      this.client.sendPing();
    }).finally(() => {
      this.pinging = null;
    });
    return this.pinging;
  }

  /** End the connection at once. Pending publishes are rejected with `reason`. */
  drop(reason: string): void {
    if (this.lostReason) return;
    this.lostReason = reason;
    const pending = [...this.inflight, ...this.queue];
    this.inflight.clear();
    this.queue = [];
    this.client.end(true);
    // end(true) does nothing while a graceful end is waiting on the socket.
    this.client.stream.destroy();
    for (const job of pending) job.reject(new Error(reason));
    for (const wake of this.idleWaiters.splice(0)) wake();
    this.resolveLost(reason);
  }

  /**
   * End the connection cleanly: let pending publishes finish, send `farewell`,
   * then DISCONNECT so the broker discards the last will. Bounded by `timeoutMs`,
   * after which the connection is dropped.
   */
  async close(timeoutMs: number, farewell?: MqttMessage): Promise<void> {
    const timer = setTimeout(() => this.drop("the sink was disconnected"), timeoutMs);
    if (farewell) this.publish(farewell).catch(() => {});
    if (this.inflight.size > 0 || this.queue.length > 0) {
      await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    }
    if (!this.lostReason) {
      await Promise.race([
        this.lost,
        new Promise<void>((resolve) => this.client.end(false, {}, () => resolve())),
      ]);
    }
    clearTimeout(timer);
    this.drop("the sink was disconnected");
  }
}
