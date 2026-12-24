import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

interface Service {
  ports?: string[];
  environment?: Record<string, string> | string[];
}

const services = (file: string) =>
  Object.entries((YAML.parse(read(file)) as { services: Record<string, Service> }).services);

/** Value of an environment variable in either compose syntax. */
function env(service: Service, name: string): string | undefined {
  const { environment } = service;
  if (!Array.isArray(environment)) return environment?.[name];
  return environment.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
}

describe.each(["docker-compose.yml", "docker-compose.ghcr.yml"])("%s", (file) => {
  it("publishes every port on loopback unless told otherwise", () => {
    const published = services(file).filter(([, service]) => service.ports);
    expect(published.length).toBeGreaterThan(0);
    for (const [name, { ports = [] }] of published) {
      if (name === "redis") {
        // Unauthenticated, so it never follows the override.
        expect(ports).toEqual(["127.0.0.1:6379:6379"]);
        continue;
      }
      for (const port of ports)
        expect(port).toMatch(/^\$\{MOVEET_BIND_ADDRESS:-127\.0\.0\.1\}:\d+:\d+$/);
    }
  });

  it("allows the UI origin and never every origin", () => {
    const configured = services(file).filter(([, s]) => env(s, "CORS_ORIGINS") !== undefined);
    const names = configured.map(([name]) => name);
    expect(names).toEqual(expect.arrayContaining(["adapter", "simulator"]));
    for (const [, service] of configured) {
      expect(env(service, "CORS_ORIGINS")).toMatch(/:-http:\/\/localhost:5012,/);
      expect(env(service, "CORS_ORIGINS")).not.toContain("*");
    }
  });

  it("gives both services the token they accept and the token they send", () => {
    const byName = Object.fromEntries(services(file));
    for (const [name, outgoing] of [
      ["simulator", "ADAPTER_API_TOKEN"],
      ["adapter", "SIMULATOR_API_TOKEN"],
    ]) {
      expect(env(byName[name], "API_TOKEN")).toBe("${API_TOKEN:-}");
      expect(env(byName[name], outgoing)).toBe("${API_TOKEN:-}");
    }
  });
});

describe("Dockerfile", () => {
  it.each(["simulator", "ws-gateway", "adapter"])(
    "makes the %s image listen on the container interface",
    (target) => {
      const stage = read("Dockerfile")
        .split(/^FROM /m)
        .find((s) => new RegExp(`^\\S+ AS ${target}\\n`).test(s));
      expect(stage).toMatch(/^\s*(?:ENV )?HOST=0\.0\.0\.0\b/m);
    }
  );
});
