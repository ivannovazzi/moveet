import { config } from "@/utils/config";
import { request as send, RequestTimeoutError } from "@/utils/request";

const BASE_URL = config.adapterUrl;

/** The headings under which a form groups its advanced fields. */
export type AdvancedGroup = "connection" | "delivery" | "payload" | "vehicles" | "tls";

export interface ConfigField {
  name: string;
  label: string;
  type: "string" | "number" | "boolean" | "json" | "password" | "select";
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  options?: Array<{ label: string; value: string }>;
  /** Kept in the form's closed section, under this heading. Not for required fields. */
  advanced?: AdvancedGroup;
}

export interface PluginInfo {
  type: string;
  /** What people call it: "Redis Streams" for `redis_streams`. */
  name: string;
  configSchema: ConfigField[];
}

export interface HealthResponse {
  source: { type: string; healthy: boolean } | null;
  sinks: Array<{ type: string; healthy: boolean }>;
  availableSources: PluginInfo[];
  availableSinks: PluginInfo[];
  realism?: RealismStatus;
}

export interface RealismStatus {
  enabled: boolean;
  devices: number;
  connected: number;
  degraded: number;
  disconnected: number;
  buffered: number;
}

export interface RealismBlock {
  config: Record<string, unknown>;
  schema: ConfigField[];
  status: RealismStatus;
}

export interface ConfigResponse {
  activeSource: string | null;
  activeSinks: string[];
  sourceConfig: Record<string, Record<string, unknown>>;
  sinkConfig: Record<string, Record<string, unknown>>;
  status: HealthResponse;
  realism?: RealismBlock;
}

interface MutationResponse {
  ok: boolean;
  status: HealthResponse;
}

export interface EmitRecordingRequest {
  recordingId: number;
  realism: "on" | "off";
  seed?: number;
}

export interface EmitAcceptedResponse {
  status: "emitting";
  jobId: string;
}

export interface EmitStatus {
  state: "idle" | "emitting" | "done" | "error";
  jobId?: string;
  emitted: number;
  total?: number;
  pct?: number;
  startedAt?: string;
  error?: string;
}

const REQUEST_TIMEOUT = 10_000;

/** Error carrying the HTTP status so callers can react (e.g. 409 = already emitting). */
export class AdapterHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "AdapterHttpError";
  }
}

/** The adapter's own `{ error }` text, which says what to correct, or nothing. */
async function errorDetail(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === "string" ? ` ${error}` : "";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const withHeaders = {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(config.adapterApiToken && { Authorization: `Bearer ${config.adapterApiToken}` }),
      ...init?.headers,
    },
  };
  try {
    return await send(`${BASE_URL}${path}`, withHeaders, REQUEST_TIMEOUT, async (res) => {
      if (!res.ok)
        throw new AdapterHttpError(
          `Adapter ${init?.method ?? "GET"} ${path}: ${res.status}${await errorDetail(res)}`,
          res.status
        );
      return (await res.json()) as T;
    });
  } catch (err) {
    if (err instanceof RequestTimeoutError) throw new Error(`Adapter ${path}: ${err.message}`);
    throw err;
  }
}

export function getHealth(): Promise<HealthResponse> {
  return request<HealthResponse>("/health");
}

export function getConfig(): Promise<ConfigResponse> {
  return request<ConfigResponse>("/config");
}

export function setSource(
  type: string,
  config?: Record<string, unknown>
): Promise<MutationResponse> {
  return request<MutationResponse>("/config/source", {
    method: "POST",
    body: JSON.stringify({ type, config }),
  });
}

export function addSink(type: string, config?: Record<string, unknown>): Promise<MutationResponse> {
  return request<MutationResponse>("/config/sinks", {
    method: "POST",
    body: JSON.stringify({ type, config }),
  });
}

export function removeSink(type: string): Promise<MutationResponse> {
  return request<MutationResponse>(`/config/sinks/${type}`, {
    method: "DELETE",
  });
}

export function setRealism(
  config: Record<string, unknown>
): Promise<{ ok: boolean; realism: RealismBlock }> {
  return request<{ ok: boolean; realism: RealismBlock }>("/config/realism", {
    method: "POST",
    body: JSON.stringify({ config }),
  });
}

export function emitRecording(body: EmitRecordingRequest): Promise<EmitAcceptedResponse> {
  return request<EmitAcceptedResponse>("/replay/emit", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function getEmitStatus(): Promise<EmitStatus> {
  return request<EmitStatus>("/replay/emit/status");
}
