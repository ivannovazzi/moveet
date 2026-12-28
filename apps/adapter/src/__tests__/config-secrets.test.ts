import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConfigField, DataSink, DataSource, PluginConfig } from "../plugins/types";
import { PluginManager } from "../plugins/manager";
import { redactConfig, restoreRedactedConfig } from "../utils/redact";
import { scrubSecrets } from "../utils/secrets";

const R = "••••••";

const REST_SCHEMA: ConfigField[] = [
  { name: "url", label: "URL", type: "string", required: true },
  { name: "headers", label: "Headers", type: "json" },
  { name: "body", label: "Body", type: "json" },
  { name: "fieldMap", label: "Field Map", type: "json" },
];
const PG_SCHEMA: ConfigField[] = [
  { name: "connectionString", label: "Connection String", type: "string" },
  { name: "host", label: "Host", type: "string" },
  { name: "password", label: "Password", type: "password" },
];
const REDIS_SCHEMA: ConfigField[] = [
  { name: "url", label: "URL", type: "string" },
  { name: "host", label: "Host", type: "string", default: "localhost" },
  { name: "port", label: "Port", type: "number", default: 6379 },
  { name: "password", label: "Password", type: "password" },
  { name: "channel", label: "Channel", type: "string" },
];

const REST_CONFIG = {
  url: "https://api.example/v1/fleet?api_key=query-secret&limit=5",
  headers: {
    Authorization: "Bearer header-secret",
    Cookie: "sid=cookie-secret",
    "X-Tenant": "tenant-secret",
    Accept: "application/json",
  },
  body: { filter: { active: true }, login: { user: "bob", password: "body-secret" } },
  fieldMap: { id: "deviceId" },
};

describe("redactConfig on nested values and URLs", () => {
  it("redacts header values, nested secrets and secret query parameters", () => {
    expect(redactConfig(REST_CONFIG, REST_SCHEMA)).toEqual({
      url: `https://api.example/v1/fleet?api_key=${R}&limit=5`,
      headers: { Authorization: R, Cookie: R, "X-Tenant": R, Accept: "application/json" },
      body: { filter: { active: true }, login: { user: "bob", password: R } },
      fieldMap: { id: "deviceId" },
    });
  });

  it("redacts headers given as a JSON string, and unparseable ones entirely", () => {
    const asString = redactConfig(
      { headers: '{"Authorization":"Bearer header-secret","Accept":"text/plain"}' },
      REST_SCHEMA
    );
    expect(JSON.parse(asString.headers as string)).toEqual({
      Authorization: R,
      Accept: "text/plain",
    });
    expect(redactConfig({ headers: "Authorization: header-secret" }, REST_SCHEMA).headers).toBe(R);
  });

  it.each([
    ["postgresql://user:pw@db.example:5432/fleet", `postgresql://${R}@db.example:5432/fleet`],
    ["postgresql://user:p/w#x@db.example/fleet", `postgresql://${R}@db.example/fleet`],
    ["postgresql://db.example/fleet", "postgresql://db.example/fleet"],
    ["host=db.example user=bob password=pw", R],
  ])("redacts credentials in the connection string %s", (connectionString, expected) => {
    expect(redactConfig({ connectionString }, PG_SCHEMA).connectionString).toBe(expected);
  });

  it.each([
    ["redis://:pw@cache:6379/0", `redis://${R}@cache:6379/0`],
    [":pw@cache:6379", `${R}@cache:6379`],
    ["user:pw@cache:6379", `${R}@cache:6379`],
    ["redis://cache:6379", "redis://cache:6379"],
  ])("redacts credentials in the url %s", (url, expected) => {
    expect(redactConfig({ url }, REDIS_SCHEMA).url).toBe(expected);
  });

  it("does not treat the message key path as a secret", () => {
    expect(redactConfig({ keyField: "metadata.deviceId" }, []).keyField).toBe("metadata.deviceId");
    const plain = { routingKey: "vehicles.{id}", tlsRejectUnauthorized: false };
    expect(redactConfig(plain, [])).toEqual(plain);
  });
});

describe("restoreRedactedConfig", () => {
  it("returns the stored config when the redacted one comes back unchanged", () => {
    const redacted = redactConfig(REST_CONFIG, REST_SCHEMA);
    expect(restoreRedactedConfig(redacted, REST_CONFIG, REST_SCHEMA)).toEqual(REST_CONFIG);
  });

  it("keeps edits next to restored secrets", () => {
    const redacted = redactConfig(REST_CONFIG, REST_SCHEMA);
    const posted = {
      ...redacted,
      url: `https://api.example/v2/fleet?api_key=${R}&limit=50`,
      headers: { ...(redacted.headers as object), Accept: "text/plain", Cookie: "sid=new" },
    };
    expect(restoreRedactedConfig(posted, REST_CONFIG, REST_SCHEMA)).toEqual({
      ...REST_CONFIG,
      url: "https://api.example/v2/fleet?api_key=query-secret&limit=50",
      headers: { ...REST_CONFIG.headers, Accept: "text/plain", Cookie: "sid=new" },
    });
  });

  it("restores into an object when the stored value was a JSON string", () => {
    const stored = { url: "https://a.example", headers: '{"Authorization":"Bearer abc123"}' };
    const posted = { url: "https://a.example", headers: { Authorization: R, Accept: "x/y" } };
    expect(restoreRedactedConfig(posted, stored, REST_SCHEMA).headers).toEqual({
      Authorization: "Bearer abc123",
      Accept: "x/y",
    });
  });

  it("accepts the defaults a form fills in for unset fields", () => {
    const stored = { url: "redis://:pw@cache:6379", channel: "a" };
    const posted = {
      url: `redis://${R}@cache:6379`,
      host: "localhost",
      port: 6379,
      password: "",
      channel: "b",
    };
    expect(restoreRedactedConfig(posted, stored, REDIS_SCHEMA)).toEqual({
      ...posted,
      url: "redis://:pw@cache:6379",
    });
  });

  it("does not send a stored secret to a different destination", () => {
    expect(() =>
      restoreRedactedConfig(
        { url: "https://elsewhere.example/v1", headers: { Authorization: R } },
        REST_CONFIG,
        REST_SCHEMA
      )
    ).toThrow(/"url" changed.*enter the secret values again/i);
    expect(() =>
      restoreRedactedConfig(
        { url: `redis://${R}@elsewhere:6379` },
        { url: "redis://:pw@cache:6379" },
        REDIS_SCHEMA
      )
    ).toThrow(/"url" changed/);
    expect(() =>
      restoreRedactedConfig(
        { connectionString: `postgresql://${R}@db.example/fleet?host=elsewhere` },
        { connectionString: "postgresql://u:p@db.example/fleet" },
        PG_SCHEMA
      )
    ).toThrow(/"connectionString" changed/);
  });

  it("refuses a placeholder it has no value for", () => {
    expect(() => restoreRedactedConfig({ password: R }, undefined, PG_SCHEMA)).toThrow(
      /"password".*no stored value/
    );
    expect(() =>
      restoreRedactedConfig(
        { url: REST_CONFIG.url, headers: { "X-New": R } },
        REST_CONFIG,
        REST_SCHEMA
      )
    ).toThrow(/"headers.X-New"/);
  });

  it("passes a config without placeholders through untouched", () => {
    const config = { url: "https://new.example", headers: { Authorization: "Bearer new" } };
    expect(restoreRedactedConfig(config, REST_CONFIG, REST_SCHEMA)).toBe(config);
  });
});

describe("PluginManager keeps secrets", () => {
  const connect = vi.fn<(config: PluginConfig) => Promise<void>>();
  const healthCheck = vi.fn<DataSink["healthCheck"]>();
  let manager: PluginManager;

  beforeEach(() => {
    connect.mockReset().mockResolvedValue();
    healthCheck.mockReset().mockResolvedValue({ healthy: true });
    manager = new PluginManager();
    const base = { connect, healthCheck, disconnect: async () => {}, configSchema: REST_SCHEMA };
    manager.registerSource("rest", () => {
      return { ...base, type: "rest", name: "REST", getVehicles: async () => [] } as DataSource;
    });
    manager.registerSink("rest", () => {
      return { ...base, type: "rest", name: "REST", publishUpdates } as DataSink;
    });
  });
  const publishUpdates = vi.fn<DataSink["publishUpdates"]>();

  it("round-trips GET /config back into source and sink without losing secrets", async () => {
    await manager.setSource("rest", REST_CONFIG);
    await manager.addSink("rest", REST_CONFIG);
    const safe = manager.getSafeConfig();
    expect(JSON.stringify(safe)).not.toMatch(/-secret/);

    await manager.setSource("rest", safe.sourceConfig.rest);
    await manager.addSink("rest", safe.sinkConfig.rest);

    expect(connect).toHaveBeenCalledTimes(4);
    for (const [config] of connect.mock.calls) expect(config).toEqual(REST_CONFIG);
    expect(manager.getConfig().sourceConfig.rest).toEqual(REST_CONFIG);
  });

  it("does not connect with, or store, an unresolved placeholder", async () => {
    await expect(
      manager.addSink("rest", { url: "https://a.example", headers: { Authorization: R } })
    ).rejects.toThrow(/no stored value/);
    expect(connect).not.toHaveBeenCalled();
    expect(manager.getConfig().sinkConfig).toEqual({});
  });

  it("reports an unresolved placeholder in a dry run and accepts a resolvable one", async () => {
    const candidate = { type: "rest", config: { url: REST_CONFIG.url, headers: { Cookie: R } } };
    const before = manager.validateConfig({ sinks: [candidate] });
    expect(before.valid).toBe(false);
    expect(before.errors[0]).toMatch(/no stored value/);
    await manager.addSink("rest", REST_CONFIG);
    expect(manager.validateConfig({ sinks: [candidate] }).valid).toBe(true);
  });

  it("removes secrets from health messages and publish errors", async () => {
    await manager.addSink("rest", REST_CONFIG);
    healthCheck.mockResolvedValue({
      healthy: false,
      message: "refused https://user:pw@api.example (Bearer header-secret)",
    });
    publishUpdates.mockRejectedValue(new Error('Invalid header value "Bearer header-secret"'));

    const status = await manager.getStatus();
    expect(status.sinks[0].message).toBe(`refused https://${R}@api.example (${R})`);

    const update = { id: "1", latitude: 0, longitude: 0 };
    const result = await manager.publishToSinks([update]);
    expect(JSON.stringify(result)).not.toContain("header-secret");

    publishUpdates.mockResolvedValue({
      attempted: 2,
      succeeded: 1,
      failures: [{ itemId: "1", error: "sent Bearer header-secret" }],
    });
    const partial = await manager.publishToSinks([update]);
    expect(partial.sinks[0].failures?.[0].error).toBe(`sent ${R}`);
  });

  it("scrubs known secrets from log lines, JSON-escaped ones included", async () => {
    await manager.addSink("rest", {
      url: "https://a.example",
      headers: { Authorization: 'Bearer quo"ted-secret' },
    });
    const line = JSON.stringify({ msg: 'header Bearer quo"ted-secret' });
    expect(scrubSecrets(line)).not.toContain("ted-secret");
    expect(() => JSON.parse(scrubSecrets(line))).not.toThrow();
  });
});

describe("validation messages", () => {
  it("does not echo the value of a secret field", () => {
    const manager = new PluginManager();
    manager.registerSink(
      "pg",
      () => ({ type: "pg", name: "pg", configSchema: PG_SCHEMA }) as unknown as DataSink
    );
    const report = manager.validateConfig({
      sinks: [{ type: "pg", config: { password: 998877 } }],
    });
    expect(report.errors).toEqual(["sink(pg).password: must be a string (got number)"]);
  });
});
