import { Pool, type PoolConfig } from "pg";
import type { VehicleUpdate } from "../../types";
import { createLogger } from "../../utils/logger";
import { configProblems, parseJsonValue } from "../coerce";
import { chunk, sendChunksParallel } from "../format/chunking";
import { parsePayloadTemplate, resolveToken, type PayloadTemplate } from "../format/template";
import type {
  ConfigField,
  DataSink,
  HealthCheckResult,
  PluginConfig,
  SinkPublishResult,
} from "../types";
import {
  ConfigReader,
  PAYLOAD_FIELDS,
  type PayloadSettings,
  renderUpdates,
  TLS_FIELDS,
  type TlsSettings,
  tlsOptions,
  within,
} from "./common";
import { errorText } from "./mqtt-connection";

const logger = createLogger("PostgresSink");

const LABEL = "PostgreSQL sink";
const DEFAULT_TABLE = "moveet_vehicle_positions";
const DEFAULT_BATCH_SIZE = 500;
/** The wire protocol counts the parameters of a statement in 16 bits. */
const MAX_PARAMETERS = 65_535;
const CLOSE_TIMEOUT_MS = 2_000;
const HEALTH_CHECK_TIMEOUT_MS = 3_000;

/** Columns of the default table: type, and where the value comes from. */
const DEFAULT_COLUMNS: Record<string, { type: string; path: string }> = {
  recorded_at: { type: "timestamptz NOT NULL", path: "time" },
  vehicle_id: { type: "text NOT NULL", path: "id" },
  vehicle_type: { type: "text", path: "type" },
  latitude: { type: "double precision NOT NULL", path: "lat" },
  longitude: { type: "double precision NOT NULL", path: "lon" },
  altitude: { type: "double precision", path: "altitude" },
  speed_kmh: { type: "double precision", path: "speedKmh" },
  heading: { type: "double precision", path: "heading" },
  accuracy: { type: "double precision", path: "accuracy" },
  payload: { type: "jsonb", path: "payload" },
};

interface PostgresConfig extends PayloadSettings {
  pool: PoolConfig;
  tls: TlsSettings | null;
  /** Quoted, ready to be put into a statement. */
  table: string;
  createTable: boolean;
  columns: PayloadTemplate;
  batchSize: number;
  connectTimeoutMs: number;
}

/**
 * Check and quote an SQL identifier. Names cannot be sent as parameters, so only
 * plain ones are accepted, which leaves nothing that could end the quotes.
 */
function quoteIdentifier(name: string, label: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name)) {
    throw new Error(
      `${LABEL}: ${label} must consist of letters, digits and underscores, start with no digit, and have at most 63 characters`
    );
  }
  return `"${name}"`;
}

function parseConfig(raw: PluginConfig): PostgresConfig {
  const read = new ConfigReader(LABEL, raw);
  const connectionString = read.text("connectionString");
  const host = read.text("host");
  if (!connectionString && !host) throw read.error("connectionString or host is required");
  if (connectionString) {
    read.url("connectionString", connectionString, ["postgres:", "postgresql:"]);
  }

  const tls = read.tls() ?? (read.boolean("tls", false) ? read.tlsDefaults() : null);
  // pg would let the connection string win without a word.
  if (tls && connectionString && /[?&]ssl\w*=/i.test(connectionString)) {
    throw read.error("set TLS either in connectionString or in the tls fields, not in both");
  }

  const tableParts = (read.text("table") ?? DEFAULT_TABLE).split(".");
  if (tableParts.length > 2) throw read.error("table must be a name or schema.name");

  const custom = parsePayloadTemplate(
    parseJsonValue(raw.columns, `${LABEL}: columns`),
    `${LABEL}: columns`
  );
  const createTable = read.boolean("createTable", false);
  if (custom && createTable) {
    throw read.error("createTable only knows the default columns; create the table yourself");
  }
  const columns =
    custom ??
    Object.fromEntries(Object.entries(DEFAULT_COLUMNS).map(([name, { path }]) => [name, path]));
  const names = Object.keys(columns);
  if (names.length === 0) throw read.error("columns must name at least one column");
  for (const name of names) quoteIdentifier(name, "each name in columns");

  const connectTimeoutMs = read.milliseconds("connectTimeoutMs", 5_000);
  return {
    pool: {
      ...(connectionString
        ? { connectionString }
        : {
            host,
            port: read.integer("port", 5432, 1, 65_535),
            user: read.text("user"),
            password: read.text("password"),
            database: read.text("database"),
          }),
      application_name: "moveet-adapter",
      max: read.integer("poolSize", 4, 1, 100),
      connectionTimeoutMillis: connectTimeoutMs,
      query_timeout: read.milliseconds("publishTimeoutMs", 5_000),
    },
    tls,
    table: tableParts.map((part) => quoteIdentifier(part, "table")).join("."),
    createTable,
    columns,
    batchSize: Math.min(
      read.integer("batchSize", DEFAULT_BATCH_SIZE, 1, MAX_PARAMETERS),
      Math.floor(MAX_PARAMETERS / names.length)
    ),
    connectTimeoutMs,
    ...read.payload(),
  };
}

/** pg would turn an array into a PostgreSQL array, which a jsonb column refuses. */
function toParameter(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  return typeof value === "object" ? JSON.stringify(value) : value;
}

function insertStatement(table: string, columns: string[], rows: number): string {
  const names = columns.map((name) => `"${name}"`).join(", ");
  let parameter = 0;
  const row = () => `(${columns.map(() => `$${++parameter}`).join(", ")})`;
  return `INSERT INTO ${table} (${names}) VALUES ${Array.from({ length: rows }, row).join(", ")}`;
}

export class PostgresSink implements DataSink {
  readonly type = "postgres";
  readonly name = "PostgreSQL";
  readonly configSchema: ConfigField[] = [
    {
      name: "connectionString",
      label: "Connection String",
      type: "string",
      placeholder: "postgresql://user:pass@host:5432/db",
      description: "Takes the place of the five fields below.",
    },
    { name: "host", label: "Host", type: "string" },
    { name: "port", label: "Port", type: "number", default: 5432 },
    { name: "user", label: "User", type: "string" },
    { name: "password", label: "Password", type: "password" },
    { name: "database", label: "Database", type: "string" },
    {
      name: "table",
      label: "Table",
      type: "string",
      default: DEFAULT_TABLE,
      placeholder: "positions or telemetry.positions",
      description: "Letters, digits and underscores, with an optional schema. Case-sensitive.",
    },
    {
      name: "createTable",
      label: "Create Table",
      type: "boolean",
      default: false,
      description: "Create the table with the default columns when it is missing.",
    },
    {
      name: "columns",
      advanced: "payload",
      label: "Columns (JSON)",
      type: "json",
      placeholder: '{"ts":"time","vehicle":"id","lat":"lat","lon":"lon","raw":"payload"}',
      description:
        "Column names and their values, in the syntax of the payload template. time is the timestamp as a date, payload the whole message.",
    },
    ...PAYLOAD_FIELDS,
    {
      name: "batchSize",
      advanced: "delivery",
      label: "Batch Size",
      type: "number",
      default: DEFAULT_BATCH_SIZE,
      description: "Most rows in one INSERT. A failed INSERT writes none of its rows.",
    },
    { name: "poolSize", label: "Pool Size", type: "number", default: 4, advanced: "connection" },
    {
      name: "connectTimeoutMs",
      label: "Connect Timeout (ms)",
      type: "number",
      default: 5000,
      advanced: "connection",
    },
    {
      name: "publishTimeoutMs",
      advanced: "delivery",
      label: "Publish Timeout (ms)",
      type: "number",
      default: 5000,
      description: "Bound on one INSERT.",
    },
    {
      name: "tls",
      advanced: "tls",
      label: "TLS",
      type: "boolean",
      default: false,
      description: "Require TLS. Also on when a TLS CA or client certificate is set.",
    },
    ...TLS_FIELDS,
  ];

  private config: PostgresConfig | null = null;
  private pool: Pool | null = null;

  validateConfig(config: PluginConfig): string[] {
    return configProblems(() => parseConfig(config));
  }

  async connect(raw: PluginConfig): Promise<void> {
    const config = parseConfig(raw);
    const pool = new Pool({
      ...config.pool,
      ...(config.tls ? { ssl: tlsOptions(config.tls, LABEL) } : {}),
    });
    // Unhandled, a lost idle connection would end the process. The pool has
    // already discarded it and opens a new one on demand.
    pool.on("error", (err) => {
      logger.warn({ err: errorText(err) }, "Idle PostgreSQL connection was lost");
    });
    try {
      if (config.createTable) {
        const columns = Object.entries(DEFAULT_COLUMNS).map(([name, c]) => `"${name}" ${c.type}`);
        await pool.query(`CREATE TABLE IF NOT EXISTS ${config.table} (${columns.join(", ")})`);
      }
      await this.checkTable(pool, config);
    } catch (err) {
      void pool.end().catch(() => {});
      throw new Error(`${LABEL}: cannot connect: ${errorText(err)}`);
    }
    this.config = config;
    this.pool = pool;
  }

  /** Needs no privilege on the table, unlike reading from it. */
  private async checkTable(pool: Pool, config: PostgresConfig): Promise<void> {
    const { rows } = await pool.query("SELECT to_regclass($1) IS NOT NULL AS found", [
      config.table,
    ]);
    if (!rows[0]?.found) {
      throw new Error(`table ${config.table} does not exist; create it or set createTable`);
    }
  }

  async disconnect(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    this.config = null;
    if (!pool) return;
    await within(pool.end(), CLOSE_TIMEOUT_MS, "not closed").catch((err) => {
      logger.debug({ err: errorText(err) }, "PostgreSQL pool did not close cleanly");
    });
  }

  async publishUpdates(updates: VehicleUpdate[]): Promise<SinkPublishResult> {
    const { pool, config } = this;
    if (!pool || !config) throw new Error(`${LABEL} not connected`);

    const columns = Object.keys(config.columns);
    const rendered = renderUpdates(updates, config, (context, payload) => {
      const values = { ...context, time: new Date(context.ts).toISOString(), payload };
      return columns.map((name) => toParameter(resolveToken(config.columns[name], values)));
    });
    const chunks = chunk(rendered.items, config.batchSize);
    const sent = await sendChunksParallel(
      { total: rendered.items.length, chunks: chunks.map((part) => async () => part) },
      async (part) => {
        await pool.query(
          insertStatement(config.table, columns, part.length),
          part.flatMap((item) => item.value)
        );
      }
    );

    const { attempted } = rendered;
    const { succeeded } = sent;
    const failures = [...rendered.failures, ...sent.failures];
    if (failures.length > 0) {
      const summary = `${LABEL}: ${succeeded} of ${attempted} updates written. First error: ${failures[0].error}`;
      if (succeeded === 0) throw new Error(summary);
      logger.warn({ attempted, succeeded, failures: failures.length }, summary);
    }
    return { attempted, succeeded, failures };
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const { pool, config } = this;
    if (!pool || !config) return { healthy: false, message: "not connected" };
    const start = Date.now();
    try {
      await within(this.checkTable(pool, config), HEALTH_CHECK_TIMEOUT_MS, "no answer");
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, message: errorText(err), latencyMs: Date.now() - start };
    }
  }
}
