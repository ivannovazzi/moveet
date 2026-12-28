# Moveet Adapter

A TypeScript/Express bridge service that connects the Moveet simulator to external fleet management systems. Built on a plugin-based architecture of **sources** (data in) and **sinks** (data out), allowing flexible integration with various APIs, databases, and message brokers.

## Architecture

```
                    GET /vehicles             POST /sync
Simulator ──────────────────────────>  Adapter  <──────────────────  Simulator
                                         │
               ┌─────────────────────────┼─────────────────────────┐
               │                         │                         │
           Sources                       │                      Sinks
         (fetch vehicles)                │               (push position updates)
               │                         │                         │
    ┌──────────┼──────────┐              │          ┌──────────────┼──────────────┐
    │          │          │              │          │         │         │         │
 GraphQL    REST     Static          MySQL      GraphQL   REST    Redpanda   Redis
                                   Postgres                       (Kafka)
                                                            Webhook   Console
                                                          MQTT  RabbitMQ  NATS
                                                       Redis Streams  Postgres
```

**Sources** fetch vehicle data from a configured backend:

| Source   | Description                                       |
| -------- | ------------------------------------------------- |
| GraphQL  | Queries a GraphQL API for vehicle data            |
| REST     | Fetches from a REST endpoint                      |
| Static   | Returns generated mock vehicles (for development) |
| MySQL    | Queries a MySQL database                          |
| Postgres | Queries a PostgreSQL database                     |

**Sinks** push vehicle position updates to one or more destinations:

| Sink           | Description                                     |
| -------------- | ----------------------------------------------- |
| GraphQL        | Pushes updates via GraphQL mutation             |
| REST           | POSTs updates to a REST endpoint                |
| Redpanda/Kafka | Publishes updates as Kafka messages via KafkaJS |
| Redis          | Publishes updates via Redis Pub/Sub             |
| MQTT           | Publishes updates to an MQTT 3.1.1 or 5 broker  |
| Redis Streams  | Appends updates to Redis streams                |
| RabbitMQ       | Publishes updates to an AMQP 0-9-1 exchange     |
| NATS           | Publishes updates to NATS or JetStream subjects |
| PostgreSQL     | Inserts updates into a table                    |
| Webhook        | POSTs updates to a webhook URL                  |
| Console        | Logs updates to stdout (for development)        |

Multiple sinks can be active simultaneously. Updates are published to all active sinks in parallel.

## Modes

The adapter auto-configures from environment variables at startup:

1. **GraphQL mode** (`API_URL` and `TOKEN` set) -- Connects to a GraphQL API as both source and sink. Fetches vehicles via query and pushes position updates via mutation.

2. **Alternative mode** (`USE_ALTERNATIVE_API=true`) -- Uses a local GraphQL API as the source and Redpanda/Kafka as the sink. Fetches up to 100 vehicles and publishes position updates to a Kafka topic.

3. **Dev mode** (no env vars configured) -- Falls back to a static source with 20 mock vehicles and a console sink. Useful for local development without any external dependencies.

Plugins can also be configured at runtime via the REST config API (see endpoints below).

## Requirements

- Node.js >= 18
- Docker (optional)

## Installation

```bash
git clone https://github.com/ivannovazzi/moveet.git
cd moveet/apps/adapter
npm install
```

## Environment Setup

Copy the example environment file:

```bash
cp .env.example .env
```

### Environment Variables

| Variable              | Default                         | Description                                                                                                                                                   |
| --------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                | `5011`                          | Server port                                                                                                                                                   |
| `HOST`                | `127.0.0.1`                     | Interface to bind. `0.0.0.0` exposes the API to the network; set `API_TOKEN` too.                                                                             |
| `CORS_ORIGINS`        | `http://localhost:5010,http://localhost:5012` | Browser origins that may read responses and send state-changing requests, comma-separated, or `*` for all. Clients that send no `Origin` are not affected. |
| `API_TOKEN`           | --                              | When set, every request except `GET /health` needs `Authorization: Bearer <token>`. See [Access control](#access-control).                                    |
| `SIMULATOR_API_TOKEN` | --                              | Token sent to the simulator when fetching recordings; set it to the simulator's `API_TOKEN`.                                                                  |
| `API_URL`             | --                              | GraphQL API URL (GraphQL mode)                                                                                                                                |
| `TOKEN`               | --                              | Auth token for GraphQL API (GraphQL mode)                                                                                                                     |
| `USE_ALTERNATIVE_API` | `false`                         | Set to `true` for alternative mode                                                                                                                            |
| `ALTERNATIVE_API_URL` | `http://localhost:4001/graphql` | Local GraphQL API URL (alternative mode)                                                                                                                      |
| `REDPANDA_BROKERS`    | `localhost:19092`               | Comma-separated Redpanda/Kafka broker addresses                                                                                                               |
| `REDPANDA_TOPIC`      | `dispatch.vehicle.positions`    | Kafka topic for vehicle position updates                                                                                                                      |
| `REALISM_CONFIG`      | `` (off)                        | JSON config for the telemetry realism engine (GPS noise / dropouts / cadence jitter). Off unless `enabled:true`. See [Telemetry realism](#telemetry-realism). |
| `ADAPTER_CONFIG_FILE` | --                              | Path to a JSON file holding `{ source, sinks, realism }` — a readable alternative to the JSON-in-env-var form. **Environment variables take precedence**: `SOURCE_TYPE` / `SINK_TYPES` override the file's type and sink list, and `SOURCE_CONFIG` / `SINK_<TYPE>_CONFIG` / `REALISM_CONFIG` are shallow-merged over the file's objects key by key. A broken file aborts startup. |

## Access control

The adapter holds credentials for other systems and can be reconfigured over HTTP, so it is closed to the network by default. It listens on `127.0.0.1` unless `HOST` says otherwise, answers `403` to a state-changing request from a browser origin that is not in `CORS_ORIGINS`, and, with `API_TOKEN` set, answers `401` to any request without the token except `GET /health`. The simulator sends no `Origin`, so it only needs the token: set its `ADAPTER_API_TOKEN` to the same value.

### Secrets in `GET /config`

Secrets are replaced by `••••••`: password fields, any key at any depth that looks like a secret (`token`, `apiKey`, ...), all header values except a few harmless ones such as `Content-Type`, and the credentials inside URLs and connection strings (`redis://••••••@cache:6379`). Error messages, health messages and log lines are cleaned of the same values.

The redacted config can be edited and posted back to `POST /config/source` or `POST /config/sinks`: each placeholder is replaced by the stored secret. The request is refused with `400` when there is no stored secret for a placeholder, or when the destination (`url`, `host`, `port`, `brokers`, `connectionString`) changed, so that a stored secret is never sent to a different server. Enter the secret again in those cases.

## API Endpoints

### Data Endpoints

**`GET /vehicles`** -- Fetches vehicles from the active source plugin.

**`POST /sync`** -- Pushes vehicle position updates to all active sink plugins. Accepts either a JSON array of updates or `{ "vehicles": [...] }`.

### Plugin Configuration Endpoints

**`GET /config`** -- Returns the current plugin configuration, with [secrets redacted](#secrets-in-get-config), and health status of all active sources/sinks.

**`POST /config/source`** -- Sets the active source plugin.

```json
{ "type": "graphql", "config": { "url": "http://localhost:4001/graphql" } }
```

**`POST /config/sinks`** -- Adds or replaces a sink plugin.

```json
{ "type": "redpanda", "config": { "brokers": "localhost:19092", "topic": "my.topic" } }
```

**`DELETE /config/sinks/:type`** -- Removes a sink plugin by type.

**`POST /config/realism`** -- Hot-applies the realism engine config at runtime (partial bodies are merged over the current config). See [Telemetry realism](#telemetry-realism).

```json
{ "config": { "enabled": true, "reportingPeriodMs": 5000, "jitterMs": 800 } }
```

**`POST /config/validate`** -- Dry run. Reports what the configuration *would* activate, with a precise per-plugin reason for anything malformed. It never mutates the running plugin set and never connects to a backend.

```bash
# Validate the current env + ADAPTER_CONFIG_FILE (re-resolved from scratch)
curl -XPOST localhost:5011/config/validate -H 'content-type: application/json' -d '{}'

# Validate a candidate before applying it
curl -XPOST localhost:5011/config/validate -H 'content-type: application/json' \
  -d '{"source":{"type":"rest","config":{"url":"http://x"}},"sinks":[{"type":"redpanda","config":{"brokers":"b:9092"}}]}'
```

Returns `{ valid, checked, configFile, source, sinks, wouldActivate, active, errors, warnings, backendConnectivity }`.
`200` with `valid:false` means the configuration is invalid (fix it); `400` means the
*request body* was malformed. `backendConnectivity.checked` is always `false` — a plugin
reported valid here can still fail to connect at startup if its backend is unreachable,
which `GET /health` shows.

**`GET /health`** -- Returns health check status for the active source and all sinks (plus a `realism` status block when the engine is active).

A sink that cannot connect at startup does not stop the adapter. It is listed as
unhealthy with the reason, publishes to it fail (or are buffered when
`SINK_OUTBOX_ENABLED` is set), and it is retried every 30 s until it connects or is
removed with `DELETE /config/sinks/:type`. A malformed configuration does stop the
adapter. A source that cannot connect at startup is handled the same way: it is listed
as unhealthy, `GET /vehicles` returns an error, and it is retried every 30 s.

### Observability

**`GET /metrics`** -- Prometheus exposition (text format) for scraping, served via `prom-client` (`src/metrics.ts`). It uses a dedicated registry and exposes the default Node/process collectors (event-loop lag, GC, heap, etc.) alongside two custom collectors:

- `adapter_sink_delivery_total{sink,outcome}` -- per-sink delivery outcome counter. `outcome` is one of `success`, `drop` (a per-item/per-chunk delivery that was attempted but not delivered), or `failure` (a whole-sink publish error). Counts are mirrored from each publish's per-sink result.
- `adapter_publish_duration_seconds{path,outcome}` -- a latency histogram for publish operations (e.g. the `POST /sync` handler), bucketed from a few milliseconds up to multiple seconds.

Delivery is **at-most-once by default**: a failed write is reported and dropped. The opt-in outbox (`SINK_OUTBOX_ENABLED`) and the per-sink circuit breaker add further `adapter_outbox_*` / `adapter_sink_breaker_*` series; see the metrics table and "Resilience & delivery semantics" in `CLAUDE.md`. Note that the outbox is **in-memory only** — it redelivers across a sink outage but not across an adapter restart, and that is a deliberate decision, not a gap.

`/metrics` (like `/health`) is exempt from the readiness gate that returns 503 while plugins are still initializing, so a scraper sees the service come up.

### Redpanda sink: payload formats

The Redpanda sink supports three output shapes via its `format` config field:

- **`dispatch`** (default) -- moveet's native event:
  `{ eventType, eventId, occurredOn, vehicleId, vehicleType, latitude, longitude, timestamp }`.
- **`canonical-avro`** -- the platform's canonical telemetry-ingest envelope,
  Confluent-AVRO encoded to `telemetry.device.raw`. Its envelope carries real
  `metadata.correlation_id` and `metadata.trace_id` sourced from the inbound
  `x-request-id` (threaded from the request via the `correlationId` middleware),
  rather than the hardcoded nulls used previously. When no request context is
  threaded through (e.g. the realism async path), both fall back to `null`,
  preserving prior behaviour. See [Canonical-AVRO schema](#canonical-avro-schema).
- **`trajectory`** -- pure-GPS telemetry consumed by the external **trajectory-engine**:
  `{ ts, deviceId, deviceType, lat, lon, speed, heading, altitude, accuracy, ignition }`.
  `deviceId` comes from the update's `id`, and `deviceType` is sourced from
  `metadata.deviceType` (omitted automatically when no metadata is present, so the
  payload stays back-compatible with rosters that carry no device type). The payload
  has no `vehicleId` — the engine resolves `deviceId → vehicleId` itself from the
  connector's assignment events. `speed` is converted km/h → m/s, `heading` is
  normalized to `[0, 360)`, `ignition` is derived from speed, and
  `altitude` is the vehicle's own on a map with road heights. On other maps it comes from
  the `defaultAltitude` config field, as `accuracy` (which moveet does not simulate)
  always does from `defaultAccuracy`.

```json
{
  "type": "redpanda",
  "config": {
    "brokers": "suite_redpanda:9092",
    "topic": "telemetry.device.raw",
    "format": "trajectory",
    "defaultAltitude": 0,
    "defaultAccuracy": 5
  }
}
```

For the engine to receive real `speed` and `heading`, run the simulator with
`ADAPTER_URL` set -- the simulator forwards both on `/sync` (without it, speed
falls back to 0 and ignition to `false`).

The Kafka key is the `keyField` config field — a dot-path resolved against each
message context (`id`, `metadata.deviceId`, etc.). For trajectory telemetry set
`keyField: "id"` so each message is keyed by the device id the trajectory engine
joins on.

### Recipe: drive the real fleet from the connector (pure config)

There is no bespoke connector source. The connector use-case is just the generic
`rest` source pointed at the connector's fleet-roster pull API, plus the
`trajectory` sink preset. The `rest` source pulls the roster, maps each
assignment's `deviceId` to the simulated entity id, and captures `deviceType` /
`vehicleId` as metadata; the `trajectory` sink keys telemetry by that `deviceId`
and emits `deviceType` from the metadata.

```bash
SOURCE_TYPE=rest
SOURCE_CONFIG={"url":"http://suite_connector:3002/api/fleet/roster","vehiclePath":"assignments","fieldMap":{"id":"deviceId"},"metadataMap":{"deviceType":"deviceType","vehicleId":"vehicleId"}}

SINK_TYPES=redpanda
SINK_REDPANDA_CONFIG={"brokers":"suite_redpanda:9092","topic":"telemetry.device.raw","format":"trajectory","keyField":"id"}
```

How it maps:

- **`vehiclePath: "assignments"`** -- iterate the roster's `assignments` array;
  each assignment is one simulated entity. (A device with no `vehicleId` simply
  carries `null` metadata; point `vehiclePath` at whichever array the roster
  endpoint returns.)
- **`fieldMap.id: "deviceId"`** -- the simulated entity's `id` **is** the real
  `deviceId`. The simulator drives one moving entity per device, so positions are
  generated per device and there is no synthetic `vehicleId → device` fan-out to
  maintain.
- **`metadataMap`** -- `deviceType` and `vehicleId` are captured into the
  update's `metadata` and flow end-to-end to the sink.
- **`format: "trajectory"` + `keyField: "id"`** -- the sink emits
  `{ ts, deviceId: <id>, deviceType: <metadata.deviceType>, lat, lon, speed (m/s),
heading, altitude, accuracy, ignition }` and keys each message by the
  `deviceId` — exactly what the trajectory engine consumes. `deviceType` is
  omitted when the roster carried none.

The roster endpoint may return coordinates or not; the `rest` source treats
position as optional (the simulator seeds positions when absent). Supply
`fieldMap.lat` / `fieldMap.lng` if the endpoint does carry coordinates.

#### Equivalent with an explicit `payloadTemplate`

`format: "trajectory"` is shorthand for the template below; use the explicit
template when you need to add or rename fields:

```bash
SINK_REDPANDA_CONFIG={"brokers":"suite_redpanda:9092","topic":"telemetry.device.raw","keyField":"id","payloadTemplate":{"ts":"ts","deviceId":"id","deviceType":"metadata.deviceType","lat":"lat","lon":"lon","speed":"speed","heading":"heading","altitude":"altitude","accuracy":"accuracy","ignition":"ignition"}}
```

### Recipe: co-locate a vehicle's devices (no jumping)

A single vehicle often carries **several devices** — e.g. a fitted GPS unit and
the driver's shift phone. If each device is driven as its own simulated entity,
the two are routed independently and the vehicle appears to "jump" between them.
The fix is two generic, composable features:

- **`groupBy` on the `rest` source** groups the roster by a field (here
  `vehicleId`) so each **vehicle** is **one** simulated entity. Every item in
  the group is recorded under `metadata.devices` as
  `{ id: <deviceId>, ...<metadataMap> }` (e.g. `{ id, deviceType }`). The entity
  `id` is the `groupBy` value; `limit` then caps the number of **groups**.
- **`filter` on the `rest` source** (optional) keeps only roster items whose
  fields match, **before** grouping and `limit`. It maps a dot-path to an
  expected value or an array of accepted values (any-of); an item is kept only
  when **every** path matches. Values compare as strings, so `1` matches `"1"`.
  `{"deviceType":"tracker"}` drops handheld devices, so a vehicle whose only
  device is a handheld is never driven and `limit: 30` means 30 vehicles with a
  tracker. `{"deviceType":["gps","tracker"]}` keeps either type. Unsafe paths
  (`__proto__`, `constructor`, `prototype`) never match.
- **`fanOut` on the `redpanda` sink** takes a dot-path to an array in the
  message context (`metadata.devices`) and emits **one message per element**.
  Every message shares the vehicle's `lat`/`lon`/`speed`/`heading`/`ts`/
  `ignition` (so all the devices are **co-located** — no jump), while the
  current element is exposed as `device` for `keyField` / `payloadTemplate`
  (`device.id`, `device.deviceType`, …). A missing/empty array emits nothing.

```bash
SOURCE_TYPE=rest
SOURCE_CONFIG={"url":"http://suite_connector:3002/api/fleet/roster","vehiclePath":"assignments","groupBy":"vehicleId","fieldMap":{"id":"deviceId"},"metadataMap":{"deviceType":"deviceType"},"limit":30}

SINK_TYPES=redpanda
SINK_REDPANDA_CONFIG={"brokers":"suite_redpanda:9092","topic":"telemetry.device.raw","keyField":"device.id","defaultAltitude":1650,"defaultAccuracy":5,"fanOut":"metadata.devices","payloadTemplate":{"ts":"ts","deviceId":"device.id","deviceType":"device.deviceType","lat":"lat","lon":"lon","speed":"speed","heading":"heading","altitude":"altitude","accuracy":"accuracy","ignition":"ignition"}}
```

Each vehicle is one moving entity; its devices ride along and are emitted at the
**same** position, keyed by each **real** `deviceId`. The trajectory engine
resolves every one of those device ids to that single vehicle — with no jumping.
All three are fully back-compatible: omit `filter` to keep every item, omit
`groupBy` for one entity per item, omit `fanOut` for one message per update.

### Chunked publishing

When a publish exceeds `batchSize`, the Redpanda sink splits it into chunks and
sends them **concurrently** (`Promise.allSettled`) rather than sequentially as it
did before. This is safe because the message stream is keyed per-entity
(per-vehicle/per-device) and chunking splits across keys, so two chunks never
carry the same key -- Kafka preserves order within a key and there is no
cross-key ordering to preserve. Parallelising lifts throughput from O(sum of
chunk latencies) to O(max chunk latency), and a transient failure in one chunk
no longer aborts the rest: failed chunks are reported (counts + `failures[]`) and
dropped (at-most-once, no DLQ), while the remaining chunks still deliver. If
**every** chunk fails (nothing delivered), the sink throws so the publisher marks
it failed. The chunk-split and parallel fan-out machinery lives in the shared
`src/plugins/format/chunking.ts`.

### Canonical-AVRO schema

The `canonical-avro` envelope's AVRO schema is no longer hardcoded inline; it is
extracted to a versioned artifact at
`src/plugins/sinks/schemas/canonical-telemetry.v1.avsc`, loaded at module init.
Keeping it as a standalone `.avsc` lets it be reviewed/diffed as a contract
artifact and round-trip tested against the real `avsc` codec (the same codec the
Confluent Schema Registry uses) in
`src/plugins/sinks/redpanda.avro-roundtrip.test.ts` -- encoding then decoding the
exact envelopes the sink emits, in-process and offline, which catches
schema/payload mismatches a mocked registry cannot. The schema is registered
under the subject `telemetry.device.raw-telemetry.location.reported`.

The Redpanda sink's reusable, transport-agnostic pieces now live under
`src/plugins/format/`: `template.ts` (the payload-template engine), `context.ts`
(per-message context + `fanOut` expansion), and `chunking.ts` (chunk split +
concurrent fan-out with per-chunk accounting). They know nothing about Kafka or
AVRO, so other sinks can reuse them, as the MQTT sink does.

### MQTT sink

Publishes to any MQTT broker over `mqtt://`, `mqtts://`, `ws://` or `wss://`.

```bash
SINK_TYPES=mqtt
SINK_MQTT_CONFIG={"url":"mqtt://localhost:1883","topic":"fleet/{fleetId|unassigned}/vehicle/{id}/position","availabilityTopic":"moveet/adapter/availability"}
```

| Field | Default | Description |
| --- | --- | --- |
| `url` | required | Broker URL. A URL with credentials in it is refused: use the two fields below, which `GET /config` can redact. |
| `username`, `password` | -- | Credentials |
| `protocolVersion` | `3.1.1` | `3.1.1` or `5` |
| `clientId` | `moveet-adapter-<random>` | Fixed for the life of the process. Must be unique per broker: two clients with one id keep disconnecting each other. |
| `topic` | `moveet/vehicles/{id}/position` | Topic template, see below. In batch mode the default is `moveet/vehicles/positions`. |
| `qos` | `1` | `0`, `1` or `2` |
| `retain` | `false` | Keep the last message per topic for new subscribers |
| `payloadTemplate` | the update as JSON | Same syntax as the Redpanda sink |
| `fanOut` | -- | Same as the Redpanda sink: one message per element of an array, reachable as `device.*` |
| `defaultAltitude`, `defaultAccuracy` | `0`, `5` | Values for the `altitude` and `accuracy` paths in `payloadTemplate` when an update has none (`altitude`: on maps without road heights) |
| `batchMode`, `batchSize` | `false`, `500` | Send `{"vehicles":[...],"timestamp":"..."}`, with at most `batchSize` vehicles per message (`0` = no limit) |
| `availabilityTopic` | off | Retained `online` / `offline` status of the adapter |
| `keepaliveSeconds` | `30` | `0` turns keepalive off |
| `connectTimeoutMs` | `5000` | Bound on the whole connect, TLS and login included |
| `publishTimeoutMs` | `5000` | Bound on one publish call |
| `reconnectPeriodMs` | `1000` | First reconnect delay, doubling up to 30 s. `0` leaves recovery to the 30 s sink sweep. |
| `maxInflight` | `20` | Unconfirmed messages at once. An MQTT 5 broker can lower it. Higher values are faster, but the broker may then drop messages for subscribers that fall behind. |
| `tlsCa`, `tlsCert`, `tlsKey`, `tlsKeyPassphrase` | -- | Path or inline PEM. Need an `mqtts://` or `wss://` URL. |
| `tlsRejectUnauthorized` | `true` | `false` skips certificate checks (dev only) |

**Topics.** A placeholder is a dot-path into the message: `{id}`, `{type}`,
`{metadata.region}`, `{device.id}`. `{fleetId}` is short for
`{metadata.fleetId}`, so the source has to supply it, for example through the
`rest` source's `metadataMap`. `{path|text}` falls back to `text`. A message with
no value and no fallback is reported as failed. Values are percent-encoded where
they contain `/`, `+`, `#`, `$`, `%` or control characters, so the id `a/b` is
published as `a%2Fb` and cannot reach another topic. In batch mode, updates are
grouped by topic: `fleet/{fleetId|none}/positions` sends one batch per fleet.

**Payload.** By default, the update as received by `POST /sync`, plus a
`timestamp` in epoch milliseconds when it has none. With MQTT 5, messages also
carry the content type and the inbound `x-request-id` as a user property.

**Delivery.** With QoS 1 or 2 an update counts as delivered once the broker has
confirmed it. With QoS 0 there is no confirmation, so a message lost on the way
is not reported. Each failed message is listed in `failures`: by vehicle id, or by
topic in batch mode. A 3.1.1 broker has no way to refuse a single message: it may
drop it silently or close the connection. MQTT 5 brokers report the refusal.

While the broker is away, publishes fail at once and nothing is queued in the MQTT
client. Messages still unconfirmed when the connection ends or
`publishTimeoutMs` passes are reported as failed and never sent again by the sink,
although the broker may already have received them. To redeliver them, enable the
outbox (`SINK_OUTBOX_ENABLED`), and expect duplicates.

**Availability.** With `availabilityTopic` set, the adapter publishes a retained
`online` after each connect and `offline` on a clean shutdown. If it crashes or
loses its network, the broker publishes `offline` as the last will. The user needs
permission to publish to that topic.

To try it with the bundled Mosquitto broker (anonymous, reachable from the other
compose services only), run this from the repository root:

```bash
SINK_TYPES=console,mqtt SINK_MQTT_CONFIG='{"url":"mqtt://mosquitto:1883"}' \
  docker compose --profile mqtt up --build
docker compose exec mosquitto mosquitto_sub -v -t 'moveet/#'
```

### Redis Streams, RabbitMQ, NATS and PostgreSQL sinks

These four share the following settings with each other, and mostly with the MQTT sink:

| Field | Default | Description |
| --- | --- | --- |
| `payloadTemplate` | the update as JSON | Same syntax as the Redpanda sink |
| `fanOut` | -- | Same as the Redpanda sink: one message per element of an array, reachable as `device.*` |
| `defaultAltitude`, `defaultAccuracy` | `0`, `5` | Values for the `altitude` and `accuracy` paths when an update has none (`altitude`: on maps without road heights) |
| `batchMode`, `batchSize` | `false`, `500` | Send `{"vehicles":[...],"timestamp":"..."}` per stream, routing key or subject. PostgreSQL has no `batchMode`; there `batchSize` is the number of rows per `INSERT`. |
| `connectTimeoutMs`, `publishTimeoutMs` | `5000`, `5000` | Bounds on connecting and on waiting for confirmation |
| `reconnectPeriodMs` | `1000` | First reconnect delay, doubling up to 30 s. `0` leaves recovery to the 30 s sink sweep. PostgreSQL has no such field, since its pool reconnects on the next use. |
| `tlsCa`, `tlsCert`, `tlsKey`, `tlsKeyPassphrase` | -- | Path or inline PEM |
| `tlsRejectUnauthorized` | `true` | `false` skips certificate checks (dev only) |

Stream names, routing keys and subjects are templates with the same placeholders as
MQTT topics, for example `{id}` and `{fleetId|unassigned}`. Separators, wildcards and
spaces in values are percent-encoded, so the id `a.b` becomes `a%2Eb` in a routing key.

An update counts as delivered once the server has confirmed it. Failed messages are
listed in `failures`. While the server is away, publishes fail and nothing is queued in
the client. The outbox (`SINK_OUTBOX_ENABLED`) redelivers them. A message that timed out
may still have arrived, so expect duplicates.

#### Redis Streams

```bash
SINK_TYPES=redis_streams
SINK_REDIS_STREAMS_CONFIG={"url":"redis://localhost:6379","stream":"moveet:fleets:{fleetId|unassigned}","maxLength":50000}
```

It is separate from the `redis` sink (Pub/Sub), so both can run at once. Each entry
has the fields `id` and `data` (JSON); in batch mode it has only `data`.

| Field | Default | Description |
| --- | --- | --- |
| `url` | -- | `redis://` or `rediss://` (TLS), optionally with login and database number. Takes the place of `host`, `port` and `db`. |
| `host`, `port`, `db` | `localhost`, `6379`, `0` | Used without `url` |
| `username`, `password` | -- | Credentials |
| `stream` | `moveet:vehicles:positions` | Stream name template. `moveet:vehicles:{id}` makes one stream per vehicle. |
| `maxLength` | `100000` | Approximate length each stream is trimmed to (`MAXLEN ~`). `0` keeps everything. |
| `pipelineSize` | `500` | Entries sent in one go |

#### RabbitMQ

```bash
SINK_TYPES=rabbitmq
SINK_RABBITMQ_CONFIG={"url":"amqp://localhost:5672","username":"moveet","password":"your-password","routingKey":"fleet.{fleetId|unassigned}.vehicle.{id}"}
```

The sink declares the exchange but no queue. Consumers bind their own, for example with
the binding key `fleet.north.#`. Messages carry `x-request-id` as a header.

| Field | Default | Description |
| --- | --- | --- |
| `url` | required | `amqp://` or `amqps://` (TLS), optionally with login and virtual host |
| `username`, `password`, `vhost` | from `url`, else `guest`, `guest`, `/` | Override the URL |
| `exchange`, `exchangeType` | `moveet.vehicles`, `topic` | `topic`, `direct` or `fanout` |
| `declareExchange` | `true` | `false` = the exchange must exist already |
| `durable` | `true` | The exchange survives a broker restart. Must match an existing exchange. |
| `routingKey` | `vehicles.{id}.position` | Routing key template. In batch mode the default is `vehicles.positions`. |
| `persistent` | `true` | Messages in durable queues survive a broker restart |
| `mandatory` | `false` | Report a message as failed when no queue is bound for it. Otherwise the broker discards it and still confirms it. |
| `maxInflight` | `500` | Unconfirmed messages per publish call |
| `heartbeatSeconds` | `30` | `0` turns heartbeats off |

#### NATS

```bash
SINK_TYPES=nats
SINK_NATS_CONFIG={"servers":"nats://localhost:4222","subject":"fleet.{fleetId|unassigned}.vehicle.{id}","jetStream":true}
```

Without JetStream, a confirmed message has reached the server, which passes it to the
subscribers connected at that moment. With `jetStream`, it has been stored by a stream.
The sink does not create the stream; for the example above, use
`nats stream add FLEET --subjects "fleet.>"`. Messages carry `x-request-id` as a header.

| Field | Default | Description |
| --- | --- | --- |
| `servers` | required | Comma-separated `nats://` or `tls://` addresses, without credentials. Any TLS field also makes TLS required. |
| `username` and `password`, or `token`, or `credentials` | -- | Use one kind of login. `credentials` is the path or the content of a `.creds` file. |
| `subject` | `moveet.vehicles.{id}.position` | Subject template. In batch mode the default is `moveet.vehicles.positions`. |
| `jetStream` | `false` | Wait until a stream has stored each message |
| `maxInflight` | `500` | JetStream only: unconfirmed messages per publish call |

#### PostgreSQL

```bash
SINK_TYPES=postgres
SINK_POSTGRES_CONFIG={"connectionString":"postgresql://moveet:your-password@localhost:5432/fleet","createTable":true}
```

| Field | Default | Description |
| --- | --- | --- |
| `connectionString` | -- | Takes the place of the next row |
| `host`, `port`, `user`, `password`, `database` | port `5432` | Used without `connectionString` |
| `table` | `moveet_vehicle_positions` | `name` or `schema.name`: letters, digits and underscores, case-sensitive |
| `createTable` | `false` | Create the table with the default columns when it is missing |
| `columns` | see below | Column names and their values, for a table of your own |
| `batchSize` | `500` | Rows per `INSERT`. A failed `INSERT` writes none of its rows. |
| `poolSize` | `4` | Connections |
| `tls` | `false` | Require TLS. Also on when `tlsCa` or `tlsCert` is set. |

The default columns are `recorded_at` (timestamptz), `vehicle_id`, `vehicle_type` (text),
`latitude`, `longitude`, `altitude`, `speed_kmh`, `heading`, `accuracy` (double precision)
and `payload` (jsonb, the whole message). The table has no index; add the one your queries
need, or turn it into a TimescaleDB hypertable on `recorded_at`.

`columns` uses the syntax of `payloadTemplate`, plus `time` for the timestamp as a date and
`payload` for the whole message:
`{"ts":"time","vehicle":"id","region":"metadata.region","raw":"payload"}`.

## Telemetry realism

An optional engine that degrades outgoing telemetry for **all** sinks to mimic
real-world device behavior. **Off by default** — it only engages when
`REALISM_CONFIG` (or a runtime `POST /config/realism`) sets `enabled: true`.
When enabled it applies three independent effects:

1. **Correlated GPS noise** -- a first-order Gauss-Markov process perturbs
   lat/lon so error _drifts_ realistically over time instead of jumping each
   tick. Reported `accuracy` is derived from the same model, and degrades in the
   poor-signal state.
2. **Connectivity dropouts (store-and-forward)** -- a 3-state Markov model
   (connected / degraded / disconnected) toggles connectivity. Updates produced
   while offline are buffered and flushed (with their original, back-dated
   timestamps) on reconnect, or dropped if `storeAndForward:false`.
3. **Jittered reporting cadence** -- emission is decoupled from ingest. The
   engine reports each device on a jittered `reportingPeriodMs`, not on every
   incoming `/sync`.

Because emission becomes asynchronous when the engine is enabled, **`POST /sync`
returns HTTP 202** (accepted) instead of per-sink results.

Configure at startup via `REALISM_CONFIG` (a JSON string), at runtime via
`POST /config/realism`, or interactively from the UI's **Realism** tab. Config
keys (all optional; sensible defaults applied):

```jsonc
{
  "enabled": false,
  "reportingPeriodMs": 5000, // nominal per-device emit period
  "jitterMs": 800, // std-dev of Gaussian cadence jitter
  "gps": {
    "connectedSigmaM": 4,
    "connectedTauS": 120,
    "degradedSigmaM": 25,
    "degradedTauS": 30,
  },
  "connectivity": {
    "meanConnectedS": 600,
    "meanDegradedS": 45,
    "meanDisconnectedS": 60,
    "degradedFromConnectedS": 120,
  },
  "storeAndForward": true,
  "maxBufferPerDevice": 500,
  "emitStaleAfterMs": 15000, // stop emitting a device with no ingest within this window (0 = never)
  "seed": 0, // optional: deterministic RNG for reproducible runs
}
```

Because emission is decoupled from ingest, the engine would otherwise replay
each device's last-known position forever — so a paused/stopped simulator (which
stops calling `/sync`) would still produce telemetry. `emitStaleAfterMs` closes
that: a device whose true state hasn't been refreshed within the window is
**quiesced and evicted** (telemetry goes quiet a few seconds after pause, and
memory stays bounded); the next ingest re-creates it fresh. Set `0` to keep
emitting the last-known position indefinitely.

`GET /config` returns a `realism` block (`{ config, schema, status }`); the
`status` reports live per-state device counts and buffered-sample totals, which
the UI Realism tab polls.

## Commands

```bash
npm run dev      # Start dev server with hot-reload (tsx watch)
npm run build    # Compile with tsc, to check that it builds; the Docker image bundles its own
npm start        # Run without reloading (NODE_ENV=production)
npm run type-check # Type-check without emitting
npm test         # Run tests (vitest)
# Lint + format run repo-wide via Biome from the root: `npm run lint` / `npm run format`
```

## Docker

Build from the monorepo root, then run:

```bash
docker build --target adapter -t moveet-adapter .
docker run -p 127.0.0.1:5011:5011 moveet-adapter
```

Override configuration with environment variables:

```bash
docker run -p 127.0.0.1:5011:5011 \
  -e USE_ALTERNATIVE_API=true \
  -e ALTERNATIVE_API_URL=http://host.docker.internal:4001/graphql \
  -e REDPANDA_BROKERS=host.docker.internal:19092 \
  moveet-adapter
```

Or run the full Moveet stack with Docker Compose, also from the monorepo root:

```bash
docker compose up --build
```

## Project Structure

```
src/
  index.ts                   # Express server, routes, plugin registration, auto-config
  metrics.ts                 # prom-client registry + custom collectors; GET /metrics handler
  utils/config.ts            # Centralized config from env vars
  types/index.ts             # Vehicle, VehicleUpdate, and enum types
  plugins/
    types.ts                 # DataSource, DataSink, PluginConfig, PublishContext interfaces
    manager.ts               # PluginManager — registry, lifecycle, fan-out
    format/                  # Sink-generic payload helpers (extracted from redpanda)
      template.ts            # Payload-template engine
      context.ts             # Per-message context + fanOut expansion
      topic.ts               # Topic templates with encoded placeholders
      chunking.ts            # Chunk split + concurrent fan-out with per-chunk accounting
    sources/
      graphql.ts             # GraphQL source
      rest.ts                # REST source
      static.ts              # Static/mock source
      mysql.ts               # MySQL source
      postgres.ts            # PostgreSQL source
    sinks/
      graphql.ts             # GraphQL sink
      rest.ts                # REST sink
      redpanda.ts            # Redpanda/Kafka sink (KafkaJS)
      redis.ts               # Redis Pub/Sub sink
      webhook.ts             # Webhook sink
      console.ts             # Console/stdout sink
      mqtt.ts                # MQTT sink (config, topics, payloads, reconnect)
      mqtt-connection.ts     # One MQTT connection: bounded, never queues offline
      redis-streams.ts       # Redis Streams sink
      rabbitmq.ts            # RabbitMQ sink (publisher confirms)
      nats.ts                # NATS sink (core and JetStream)
      postgres.ts            # PostgreSQL table sink
      common.ts              # Settings, messages and results those four share
      reconnecting.ts        # Reconnect with backoff for RabbitMQ and NATS
      schemas/
        canonical-telemetry.v1.avsc  # Versioned canonical telemetry AVRO schema
```

## License

MIT
