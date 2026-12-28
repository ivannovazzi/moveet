import { describe, expect, it } from "vitest";
import type { DataSink, DataSource } from "../types";
import { GraphQLSource } from "../sources/graphql";
import { MySQLSource } from "../sources/mysql";
import { PostgresSource } from "../sources/postgres";
import { RestSource } from "../sources/rest";
import { GraphQLSink } from "./graphql";
import { MqttSink } from "./mqtt";
import { NatsSink } from "./nats";
import { PostgresSink } from "./postgres";
import { RabbitMqSink } from "./rabbitmq";
import { RedisPubSubSink } from "./redis";
import { RedisStreamsSink } from "./redis-streams";
import { RedpandaSink } from "./redpanda";
import { RestSink } from "./rest";
import { WebhookSink } from "./webhook";

/**
 * A plugin without a connection must say so. Returning normally would count as a
 * delivery in the metrics, the breaker, the outbox and the /sync status.
 */
const sinks: DataSink[] = [
  new GraphQLSink(),
  new MqttSink(),
  new NatsSink(),
  new PostgresSink(),
  new RabbitMqSink(),
  new RedisPubSubSink(),
  new RedisStreamsSink(),
  new RedpandaSink(),
  new RestSink(),
  new WebhookSink(),
];
const sources: DataSource[] = [
  new GraphQLSource(),
  new MySQLSource(),
  new PostgresSource(),
  new RestSource(),
];

describe("plugins without a connection", () => {
  it.each(sinks)("$type sink rejects a publish and is unhealthy", async (sink) => {
    const updates = [{ id: "v1", latitude: 1, longitude: 2 }];
    await expect(sink.publishUpdates(updates)).rejects.toThrow(/not connected/);
    expect((await sink.healthCheck()).healthy).toBe(false);
    await expect(sink.disconnect()).resolves.toBeUndefined();
  });

  it.each(sources)("$type source rejects a read and is unhealthy", async (source) => {
    await expect(source.getVehicles()).rejects.toThrow(/not connected/);
    expect((await source.healthCheck()).healthy).toBe(false);
  });
});
