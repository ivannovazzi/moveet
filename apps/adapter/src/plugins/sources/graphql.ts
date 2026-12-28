import { gql, type GraphQLClient } from "graphql-request";
import type { ConfigField, DataSource, HealthCheckResult, PluginConfig } from "../types";
import type { ExportVehicle, Vehicle } from "../../types";
import { MedicalType } from "../../types";
import { createLogger } from "../../utils/logger";
import { getNestedValue, isSafePath } from "../utils";
import { createResilientGraphQLClient } from "../graphqlClient";
import { coerceJsonObject } from "../coerce";

const logger = createLogger("GraphQLSource");

function isMedical(vehicle: Vehicle): boolean {
  return Object.values(MedicalType).includes(vehicle.vehicleTypeRef?.value as MedicalType);
}

const DEFAULT_QUERY = `query { vehicles { nodes { id callsign isOnline _currentShift { id } _trackingType vehicleTypeRef { value } latitude longitude } } }`;
const DEFAULT_VEHICLE_PATH = "vehicles.nodes";
const DEFAULT_FIELD_MAP = {
  id: "id",
  name: "callsign",
  lat: "latitude",
  lng: "longitude",
};

export class GraphQLSource implements DataSource {
  readonly type = "graphql";
  readonly name = "GraphQL";
  readonly configSchema: ConfigField[] = [
    { name: "url", label: "URL", type: "string", required: true },
    { name: "token", label: "Auth Token", type: "password" },
    { name: "query", label: "Query", type: "string", default: DEFAULT_QUERY },
    {
      name: "vehiclePath",
      label: "Vehicle Path",
      type: "string",
      default: "vehicles.nodes",
    },
    {
      name: "maxVehicles",
      label: "Max Vehicles",
      type: "number",
      default: 0,
      advanced: "vehicles",
    },
    {
      name: "filter",
      advanced: "vehicles",
      label: "Filter",
      type: "select",
      options: [
        { label: "None", value: "none" },
        { label: "Medical", value: "medical" },
      ],
    },
    { name: "fieldMap", label: "Field Map", type: "json", advanced: "vehicles" },
    {
      name: "timeoutMs",
      advanced: "connection",
      label: "Request Timeout (ms)",
      type: "number",
      default: 10000,
      description: "Per-request timeout; the request is aborted and retried/failed after this.",
    },
    {
      name: "maxRetries",
      advanced: "connection",
      label: "Max Attempts",
      type: "number",
      default: 3,
      description: "Total attempts on transient failures (1 = no retry).",
    },
  ];
  private client: GraphQLClient | null = null;
  private query: string = DEFAULT_QUERY;
  private vehiclePath: string = DEFAULT_VEHICLE_PATH;
  private maxVehicles: number = 0;
  private fieldMap: { id: string; name: string; lat: string; lng: string } = {
    ...DEFAULT_FIELD_MAP,
  };
  private filterFn: ((vehicle: Record<string, unknown>) => boolean) | null = null;

  async connect(config: PluginConfig): Promise<void> {
    const url = (config.url as string) || (config.apiUrl as string);
    if (!url) throw new Error("GraphQL source requires url");

    const headers = { ...coerceJsonObject(config.headers, "GraphQL source: headers") };
    if (config.token) {
      headers["Authorization"] = `Bearer ${config.token as string}`;
    }

    this.client = createResilientGraphQLClient(url, headers, {
      timeoutMs: config.timeoutMs != null ? Number(config.timeoutMs) : undefined,
      maxRetries: config.maxRetries != null ? Number(config.maxRetries) : undefined,
    });

    if (config.query) {
      const q = (config.query as string).trim();
      if (!/query/i.test(q)) {
        throw new Error("GraphQL source: query must contain a 'query' keyword");
      }
      if (/\b(mutation|subscription)\b/i.test(q)) {
        throw new Error(
          "GraphQL source: query must not contain 'mutation' or 'subscription' keywords"
        );
      }
      this.query = q;
    }
    if (config.vehiclePath) this.vehiclePath = config.vehiclePath as string;
    if (config.maxVehicles) this.maxVehicles = config.maxVehicles as number;

    if (config.fieldMap) {
      const fm = coerceJsonObject<Partial<typeof DEFAULT_FIELD_MAP>>(
        config.fieldMap,
        "GraphQL source: fieldMap"
      );
      const unsafePaths = Object.entries(fm).filter(
        ([, v]) => typeof v === "string" && !isSafePath(v)
      );
      if (unsafePaths.length > 0) {
        throw new Error(
          `GraphQL source: unsafe field map paths: ${unsafePaths.map(([k]) => k).join(", ")}`
        );
      }
      this.fieldMap = {
        ...DEFAULT_FIELD_MAP,
        ...fm,
      };
    }

    if (typeof config.filter === "string" && config.filter.toLowerCase() === "medical") {
      this.filterFn = (v) => isMedical(v as unknown as Vehicle);
    } else if (typeof config.filter === "function") {
      this.filterFn = config.filter as (vehicle: Record<string, unknown>) => boolean;
    }
  }

  async disconnect(): Promise<void> {
    this.client = null;
  }

  async getVehicles(): Promise<ExportVehicle[]> {
    if (!this.client) {
      throw new Error("GraphQLSource: not connected");
    }
    try {
      const response = await this.client.request<Record<string, unknown>>(gql`
        ${this.query}
      `);
      let vehicles = getNestedValue(response, this.vehiclePath) as Record<string, unknown>[];
      if (!Array.isArray(vehicles)) {
        throw new Error(
          `GraphQLSource: expected array at path "${this.vehiclePath}", got ${typeof vehicles}`
        );
      }

      if (this.filterFn) {
        vehicles = vehicles.filter(this.filterFn);
      }

      if (this.maxVehicles > 0) {
        vehicles = vehicles.slice(0, this.maxVehicles);
      }

      return vehicles.flatMap((v) => {
        // `?? NaN` because Number(null) is 0: a vehicle without a fix would
        // otherwise pass as being at 0,0.
        const lat = Number(getNestedValue(v, this.fieldMap.lat) ?? Number.NaN);
        const lng = Number(getNestedValue(v, this.fieldMap.lng) ?? Number.NaN);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
        const id = String(getNestedValue(v, this.fieldMap.id) ?? "");
        const name = String(getNestedValue(v, this.fieldMap.name) ?? id);
        return [{ id, name, position: [lat, lng] as [number, number] }];
      });
    } catch (error) {
      logger.error({ err: error }, "GraphQL source error");
      throw error;
    }
  }

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.client) return { healthy: false, message: "not connected" };
    try {
      await this.client.request(gql`
        {
          __typename
        }
      `);
      return { healthy: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { healthy: false, message };
    }
  }
}
