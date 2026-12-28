import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactConfig } from "../../utils/redact";

type Query = (sql: string, values: unknown[]) => Promise<{ rows: unknown[] }>;

const pools: FakePool[] = [];
const found: Query = async () => ({ rows: [{ found: true }] });

class FakePool extends EventEmitter {
  static respond: Query = found;
  query = vi.fn((sql: string, values: unknown[] = []) => FakePool.respond(sql, values));
  end = vi.fn(async () => {});
  constructor(readonly options: any) {
    super();
    pools.push(this);
  }
  inserts = () =>
    this.query.mock.calls
      .filter(([sql]) => sql.startsWith("INSERT"))
      .map(([sql, values = []]) => [sql, values] as const);
}

vi.mock("pg", () => ({ Pool: FakePool }));

const { PostgresSink } = await import("./postgres");

const at = (id: string, extra: object = {}) => ({ id, latitude: -1.3, longitude: 36.8, ...extra });

async function connectSink(config: object = {}) {
  const sink = new PostgresSink();
  await sink.connect({ host: "db", ...config });
  return { sink, pool: pools.at(-1)! };
}

afterEach(() => {
  pools.length = 0;
  FakePool.respond = found;
});

describe("PostgresSink", () => {
  it("inserts all rows in one statement with parameters", async () => {
    const { sink, pool } = await connectSink();
    const hostile = "v1'); DROP TABLE x; --";
    const result = await sink.publishUpdates([
      at(hostile, { timestamp: 0, speed: 36, type: "car" }),
      at("v2"),
    ]);
    expect(result).toEqual({ attempted: 2, succeeded: 2, failures: [] });
    const [sql, values] = pool.inserts()[0];
    expect(sql).toMatch(
      /^INSERT INTO "moveet_vehicle_positions" \("recorded_at", .*"payload"\) VALUES \(\$1, .*\$10\), \(\$11, .*\$20\)$/
    );
    expect(sql).not.toContain("DROP");
    expect(values.slice(0, 5)).toEqual(["1970-01-01T00:00:00.000Z", hostile, "car", -1.3, 36.8]);
    expect(values[6]).toBe(36);
    expect(JSON.parse(String(values[9]))).toMatchObject({ id: hostile, speed: 36 });
    expect(values[12]).toBeNull();
  });

  it("stores the vehicle's own altitude, and the default only without one", async () => {
    const { sink, pool } = await connectSink({ defaultAltitude: 1650 });
    await sink.publishUpdates([
      at("hill", { altitude: 371.5 }),
      at("sea", { altitude: 0 }),
      at("v"),
    ]);
    const [sql, values] = pool.inserts()[0];
    const columns = sql.match(/\((.*?)\)/)![1].split(", ");
    const altitude = columns.indexOf('"altitude"');
    const rows = [0, 1, 2].map((row) => values.slice(row * columns.length));
    expect(rows.map((row) => row[altitude])).toEqual([371.5, 0, 1650]);
    expect(JSON.parse(String(rows[0][columns.indexOf('"payload"')])).altitude).toBe(371.5);
  });

  it("writes to chosen columns of a table in a schema", async () => {
    const { sink, pool } = await connectSink({
      table: "telemetry.positions",
      columns: '{"ts":"time","vehicle":"device.id","tags":"metadata.tags","source":"=moveet"}',
      fanOut: "metadata.devices",
    });
    const metadata = { devices: [{ id: "d1" }, { id: "d2" }], tags: ["a"] };
    expect(await sink.publishUpdates([at("v1", { metadata }), at("v2")])).toMatchObject({
      attempted: 2,
      succeeded: 2,
    });
    const [sql, values] = pool.inserts()[0];
    expect(sql).toContain(
      'INSERT INTO "telemetry"."positions" ("ts", "vehicle", "tags", "source")'
    );
    expect(values.slice(1, 4)).toEqual(["d1", '["a"]', "moveet"]);
  });

  it("splits at batchSize and reports a failed INSERT", async () => {
    const { sink, pool } = await connectSink({ batchSize: 2 });
    FakePool.respond = async (_sql, values) => {
      if (values.includes("c")) throw new Error("value out of range");
      return { rows: [] };
    };
    expect(await sink.publishUpdates([at("a"), at("b"), at("c")])).toEqual({
      attempted: 3,
      succeeded: 2,
      failures: [{ itemId: "chunk-1", error: "value out of range" }],
    });
    expect(pool.inserts()).toHaveLength(2);
    await expect(sink.publishUpdates([at("c")])).rejects.toThrow(/0 of 1 .*out of range/);
  });

  it("never exceeds the parameter limit of one statement", async () => {
    const { sink, pool } = await connectSink({ batchSize: 60_000 });
    await sink.publishUpdates(Array.from({ length: 7_000 }, (_, i) => at(`v${i}`)));
    expect(pool.inserts().map(([, values]) => values.length)).toEqual([65_530, 4_470]);
  });

  it("creates the table only when asked", async () => {
    const plain = await connectSink();
    expect(plain.pool.query.mock.calls.join()).not.toContain("CREATE");
    const { pool } = await connectSink({ createTable: "true" });
    expect(pool.query.mock.calls[0][0]).toMatch(
      /^CREATE TABLE IF NOT EXISTS "moveet_vehicle_positions" \("recorded_at" timestamptz NOT NULL/
    );
  });

  it("refuses to start without the table and closes the pool", async () => {
    FakePool.respond = async () => ({ rows: [{ found: false }] });
    await expect(new PostgresSink().connect({ host: "db" })).rejects.toThrow(/does not exist/);
    expect(pools[0].end).toHaveBeenCalled();
  });

  it("reports an outage and recovers with the pool", async () => {
    const { sink, pool } = await connectSink();
    pool.emit("error", new Error("terminating connection"));
    FakePool.respond = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    expect(await sink.healthCheck()).toMatchObject({
      healthy: false,
      message: "connect ECONNREFUSED",
    });
    FakePool.respond = found;
    expect(await sink.healthCheck()).toMatchObject({ healthy: true });
    await sink.disconnect();
    expect(pool.end).toHaveBeenCalled();
  });

  it("bounds connecting and queries, and turns TLS on", async () => {
    const { pool } = await connectSink({ tls: "true", publishTimeoutMs: 700 });
    expect(pool.options).toMatchObject({
      query_timeout: 700,
      connectionTimeoutMillis: 5_000,
      ssl: { rejectUnauthorized: true },
    });
    const connectionString = "postgresql://sim@db/fleet?sslmode=require";
    expect((await connectSink({ connectionString })).pool.options.ssl).toBeUndefined();
  });

  it.each([
    [{}, /connectionString or host/],
    [{ connectionString: "mysql://db" }, /postgres:\/\//],
    [{ connectionString: "postgres://db?sslmode=require", tls: true }, /not in both/],
    [{ host: "db", table: 'x"; DROP TABLE y; --' }, /table must consist of letters/],
    [{ host: "db", table: "a.b.c" }, /schema\.name/],
    [{ host: "db", table: "x".repeat(64) }, /at most 63/],
    [{ host: "db", columns: { 'a"b': "id" } }, /each name in columns/],
    [{ host: "db", columns: "{}" }, /at least one column/],
    [{ host: "db", columns: { a: "id" }, createTable: true }, /createTable only knows/],
    [{ host: "db", batchSize: 0 }, /batchSize/],
  ])("rejects %j", (config, message) => {
    expect(new PostgresSink().validateConfig(config).join()).toMatch(message);
  });

  it("hides secrets", () => {
    const config = {
      connectionString: "postgresql://sim:hidden-1@db/fleet",
      password: "hidden-2",
      tlsKey: "hidden-3",
    };
    const { configSchema } = new PostgresSink();
    expect(JSON.stringify(redactConfig(config, configSchema))).not.toContain("hidden");
  });
});
