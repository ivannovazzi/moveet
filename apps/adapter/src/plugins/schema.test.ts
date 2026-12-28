import { describe, expect, it } from "vitest";
import { ConsoleSink } from "./sinks/console";
import { GraphQLSink } from "./sinks/graphql";
import { MqttSink } from "./sinks/mqtt";
import { NatsSink } from "./sinks/nats";
import { PostgresSink } from "./sinks/postgres";
import { RabbitMqSink } from "./sinks/rabbitmq";
import { RedisPubSubSink } from "./sinks/redis";
import { RedisStreamsSink } from "./sinks/redis-streams";
import { RedpandaSink } from "./sinks/redpanda";
import { RestSink } from "./sinks/rest";
import { WebhookSink } from "./sinks/webhook";
import { GraphQLSource } from "./sources/graphql";
import { MySQLSource } from "./sources/mysql";
import { PostgresSource } from "./sources/postgres";
import { RestSource } from "./sources/rest";
import { StaticSource } from "./sources/static";

/** What the dashboard shows of every plugin: its name, and a form from its fields. */
const plugins = [
  [new RedisPubSubSink(), "Redis Pub/Sub"],
  [new RedisStreamsSink(), "Redis Streams"],
  [new RabbitMqSink(), "RabbitMQ"],
  [new NatsSink(), "NATS"],
  [new PostgresSink(), "PostgreSQL"],
  [new MqttSink(), "MQTT"],
  [new RedpandaSink(), "Redpanda / Kafka"],
  [new WebhookSink(), "Webhook"],
  [new RestSink(), "REST"],
  [new GraphQLSink(), "GraphQL"],
  [new ConsoleSink(), "Console"],
  [new GraphQLSource(), "GraphQL"],
  [new RestSource(), "REST"],
  [new MySQLSource(), "MySQL"],
  [new PostgresSource(), "PostgreSQL"],
  [new StaticSource(), "Static"],
] as const;

describe.each(plugins)("schema of $type", (plugin, name) => {
  it(`is called ${name}`, () => {
    expect(plugin.name).toBe(name);
  });

  it("names every field once", () => {
    const fields = plugin.configSchema.map((field) => field.name);
    expect(new Set(fields).size).toBe(fields.length);
  });

  it("never marks a required field as advanced, and shows some fields at once", () => {
    const advanced = plugin.configSchema.filter((field) => field.advanced);
    expect(advanced.filter((field) => field.required)).toEqual([]);
    expect(plugin.configSchema.length - advanced.length).toBeGreaterThan(0);
  });
});
