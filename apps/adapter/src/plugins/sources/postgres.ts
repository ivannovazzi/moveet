import type { PoolConfig } from "pg";
import { Pool } from "pg";
import type { ConfigField, DataSource, HealthCheckResult, PluginConfig } from "../types";
import type { ExportVehicle } from "../../types";
import { coerceJsonObject } from "../coerce";
import { validateSqlQuery } from "./sql-validation";
import { createLogger } from "../../utils/logger";

const logger = createLogger("PostgresSource");

interface PostgresFieldMap {
  id?: string;
  name?: string;
  lat?: string;
  lng?: string;
}

interface PostgresConfig extends PluginConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  query?: string;
  fieldMap?: PostgresFieldMap;
}

const DEFAULT_QUERY = "SELECT id, name, latitude, longitude FROM vehicles";

/** Upper bound on opening a connection (ms). */
const CONNECTION_TIMEOUT_MS = 10_000;

export class PostgresSource implements DataSource {
  readonly type = "postgres";
  readonly name = "PostgreSQL Database";
  readonly configSchema: ConfigField[] = [
    {
      name: "connectionString",
      label: "Connection String",
      type: "string",
      placeholder: "postgresql://user:pass@host:5432/db",
    },
    { name: "host", label: "Host", type: "string" },
    { name: "port", label: "Port", type: "number", default: 5432 },
    { name: "user", label: "User", type: "string" },
    { name: "password", label: "Password", type: "password" },
    { name: "database", label: "Database", type: "string" },
    {
      name: "query",
      label: "Query",
      type: "string",
      default: DEFAULT_QUERY,
      placeholder:
        "Read-only SELECT only. DDL/DML keywords, comments, and multi-statement queries are blocked.",
    },
    { name: "fieldMap", label: "Field Map", type: "json" },
  ];
  private pool: Pool | null = null;
  private query: string = DEFAULT_QUERY;
  private fieldMap: Required<PostgresFieldMap> = {
    id: "id",
    name: "name",
    lat: "latitude",
    lng: "longitude",
  };

  async connect(config: PluginConfig): Promise<void> {
    const cfg = config as PostgresConfig;

    const rawQuery = cfg.query || DEFAULT_QUERY;
    const validation = validateSqlQuery(rawQuery);
    if (!validation.valid) {
      throw new Error(`PostgresSource: invalid query — ${validation.reason}`);
    }
    this.query = rawQuery;

    if (cfg.fieldMap) {
      this.fieldMap = {
        ...this.fieldMap,
        ...coerceJsonObject<PostgresFieldMap>(cfg.fieldMap, "PostgresSource: fieldMap"),
      };
    }

    // pg waits forever for a connection by default, which would hang GET
    // /vehicles and GET /health on an unreachable host.
    const limits = { max: 10, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS };
    const poolConfig: PoolConfig = cfg.connectionString
      ? { connectionString: cfg.connectionString, ...limits }
      : {
          host: cfg.host,
          port: cfg.port || 5432,
          user: cfg.user,
          password: cfg.password,
          database: cfg.database,
          ...limits,
        };

    this.pool = new Pool(poolConfig);
    // The pool emits "error" when an idle client loses its connection (for
    // example on a database restart). Unhandled, that would end the process; the
    // pool has already discarded the client and opens a new one on demand.
    this.pool.on("error", (err) => {
      logger.warn({ err: err.message }, "Idle PostgreSQL client lost its connection");
    });
  }

  async disconnect(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  async getVehicles(): Promise<ExportVehicle[]> {
    if (!this.pool) {
      throw new Error("PostgresSource: not connected");
    }

    const result = await this.pool.query(this.query);
    const records = result.rows as Record<string, unknown>[];

    if (records.length > 0) {
      const firstRow = records[0];
      const columns = Object.keys(firstRow);
      for (const [field, column] of Object.entries(this.fieldMap)) {
        if (!columns.includes(column)) {
          logger.warn(
            { field, column, availableColumns: columns },
            `fieldMap.${field} references column "${column}" which does not exist in query results`
          );
        }
      }
    }

    return records.flatMap((row, index) => {
      const idVal = row[this.fieldMap.id];
      const latVal = row[this.fieldMap.lat];
      const lngVal = row[this.fieldMap.lng];

      // NULL columns count as missing too: Number(null) is 0, which would place
      // the vehicle at 0,0.
      if (idVal == null || latVal == null || lngVal == null) {
        logger.warn(
          { rowIndex: index, id: idVal, lat: latVal, lng: lngVal },
          `Skipping row ${index}: missing critical field(s)`
        );
        return [];
      }

      const id = String(idVal);
      const name = String(row[this.fieldMap.name] ?? id);
      const lat = Number(latVal);
      const lng = Number(lngVal);

      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        logger.warn({ vehicleId: id, lat, lng }, `Skipping vehicle "${id}": invalid coordinates`);
        return [];
      }

      return [{ id, name, position: [lat, lng] as [number, number] }];
    });
  }

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.pool) return { healthy: false, message: "not connected" };
    try {
      const client = await this.pool.connect();
      try {
        await client.query("SELECT 1");
        return { healthy: true };
      } finally {
        // Always return the client to the pool, even if the probe query throws —
        // otherwise repeated failing health checks exhaust the pool.
        client.release();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { healthy: false, message };
    }
  }
}
