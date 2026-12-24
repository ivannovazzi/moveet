import type { ExportVehicle, Fleet } from "../types";
import type { ConfigField, DataSink, DataSource, HealthCheckResult } from "./types";

/**
 * Stand-ins for a configured plugin that could not connect at startup.
 *
 * They hold the plugin's place in the manager, so it is reported as unhealthy and
 * every use of it fails with the reason. The failed instance itself is not kept:
 * its connect() may have stopped half way, leaving settings unread, and it could
 * then pass a health check or send data it should not.
 */
abstract class NotConnected {
  readonly configSchema: ConfigField[] = [];

  constructor(
    readonly type: string,
    /** Why the latest attempt to connect failed. */
    public reason: string
  ) {}

  get name(): string {
    return this.type;
  }

  async connect(): Promise<void> {
    throw this.error();
  }

  async disconnect(): Promise<void> {}

  async healthCheck(): Promise<HealthCheckResult> {
    return { healthy: false, message: this.error().message };
  }

  protected error(): Error {
    return new Error(`not connected: ${this.reason}`);
  }
}

export class NotConnectedSink extends NotConnected implements DataSink {
  async publishUpdates(): Promise<void> {
    throw this.error();
  }
}

export class NotConnectedSource extends NotConnected implements DataSource {
  async getVehicles(): Promise<ExportVehicle[]> {
    throw this.error();
  }

  async getFleets(): Promise<Fleet[]> {
    throw this.error();
  }
}
