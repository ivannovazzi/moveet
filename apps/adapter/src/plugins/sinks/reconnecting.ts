import type { Logger } from "pino";
import type { ConfigField } from "../types";
import { errorText } from "./mqtt-connection";

/** One network connection that is used until it ends and never reconnects by itself. */
export interface Link {
  /** Settles with the reason once the connection has ended, for any cause. */
  readonly lost: Promise<string>;
  /** End it cleanly, in bounded time. */
  close(): Promise<void>;
}

export interface ReconnectingOptions<L extends Link> {
  /** Connect. When `signal` aborts, the attempt must release what it opened. */
  open(signal: AbortSignal): Promise<L>;
  /** Bound on one attempt (ms). */
  timeoutMs: number;
  /** First delay after a loss, doubling up to 30 s. 0 = leave it to the adapter's sweep. */
  reconnectPeriodMs: number;
  logger: Logger;
}

const MAX_RECONNECT_DELAY_MS = 30_000;

/**
 * Holds the current {@link Link} and opens a new one after a loss.
 *
 * The clients can reconnect by themselves, but then they keep unsent messages and
 * deliver them later, after the sink has reported them as failed. With a new link
 * each time, messages live and die with their connection, and retrying stays the
 * job of the adapter's outbox.
 */
export class Reconnecting<L extends Link> {
  current: L | null = null;
  lastError: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly lifetime = new AbortController();

  constructor(private readonly options: ReconnectingOptions<L>) {}

  /** The first connect. Throws when it fails, and then does not retry. */
  async start(): Promise<void> {
    const { signal: stopped } = this.lifetime;
    const attempt = AbortSignal.any([stopped, AbortSignal.timeout(this.options.timeoutMs)]);
    const opening = this.options.open(attempt);
    let abort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      abort = () => {
        const reason = stopped.aborted
          ? "connection attempt cancelled"
          : `no answer within ${this.options.timeoutMs}ms`;
        reject(new Error(reason));
      };
      attempt.addEventListener("abort", abort, { once: true });
    });
    let link: L;
    try {
      link = await Promise.race([opening, aborted]);
    } catch (err) {
      // The attempt may still succeed after its time is up; nobody would close it.
      opening.then(
        (late) => late.close(),
        () => {}
      );
      throw err;
    } finally {
      attempt.removeEventListener("abort", abort);
    }
    if (stopped.aborted) {
      await link.close();
      throw new Error("connection attempt cancelled");
    }
    this.current = link;
    this.lastError = null;
    void link.lost.then((reason) => {
      this.current = null;
      this.lastError = reason;
      if (stopped.aborted) return;
      this.options.logger.warn({ reason }, "Lost the connection");
      this.schedule(this.options.reconnectPeriodMs);
    });
  }

  private schedule(delayMs: number): void {
    if (this.options.reconnectPeriodMs === 0 || this.lifetime.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.start().then(
        () => this.options.logger.info("Reconnected"),
        (err) => {
          this.lastError = errorText(err);
          this.options.logger.debug({ err: this.lastError }, "Reconnect attempt failed");
          this.schedule(Math.min(delayMs * 2, MAX_RECONNECT_DELAY_MS));
        }
      );
    }, delayMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.lifetime.abort();
    clearTimeout(this.timer);
    const link = this.current;
    this.current = null;
    await link?.close();
  }
}

export const RECONNECT_FIELD: ConfigField = {
  name: "reconnectPeriodMs",
  advanced: "connection",
  label: "Reconnect Delay (ms)",
  type: "number",
  default: 1000,
  description:
    "First delay after losing the server; doubles up to 30 s. 0 = leave it to the adapter's reconnect sweep.",
};
