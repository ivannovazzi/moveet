import type { ApiResponse } from "@/types";
import { config } from "./config";

/**
 * The message to surface for a rejected request.
 *
 * The simulator answers a rejected request with `{ error, details? }` — the part
 * an operator can act on ("pickup is outside the road network bounds"). A bare
 * `POST /jobs failed with status 400` tells them nothing, so prefer the body and
 * keep the status line only as the fallback for an absent or unparseable one.
 */
async function readErrorMessage(
  res: { status: number; json?: () => Promise<unknown> },
  label: string
): Promise<string> {
  const fallback = `${label} failed with status ${res.status}`;
  try {
    const body = (await res.json?.()) as { error?: unknown; details?: unknown } | undefined;
    if (!body || typeof body !== "object") return fallback;
    const base = typeof body.error === "string" ? body.error : undefined;
    const details = Array.isArray(body.details)
      ? body.details.filter((d): d is string => typeof d === "string").join("; ")
      : undefined;
    if (base && details) return `${base}: ${details}`;
    return base ?? fallback;
  } catch {
    // A non-JSON error body is no worse than no body — fall back to the status.
    return fallback;
  }
}

export class HttpClient {
  constructor(
    private baseUrl: string,
    private token: string = config.apiToken
  ) {}

  /** `fetch` against the base URL, with the API token when one is configured. */
  private send(path: string, init?: RequestInit): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    if (this.token) {
      const headers = { ...init?.headers, Authorization: `Bearer ${this.token}` };
      return fetch(url, { ...init, headers });
    }
    return init ? fetch(url, init) : fetch(url);
  }

  async get<T>(path: string): Promise<ApiResponse<T>> {
    try {
      const res = await this.send(path);
      if (!res.ok)
        return {
          data: undefined,
          error: await readErrorMessage(res, `GET ${path}`),
          status: res.status,
        };
      // 204: there is nothing to return, and that is the answer.
      if (res.status === 204) return { data: undefined };
      const data = await res.json();
      return { data };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { data: undefined, error: errorMessage };
    }
  }

  async delete<T>(path: string): Promise<ApiResponse<T>> {
    try {
      const res = await this.send(path, { method: "DELETE" });
      if (!res.ok) {
        return {
          data: undefined,
          error: await readErrorMessage(res, `DELETE ${path}`),
          status: res.status,
        };
      }
      // DELETE endpoints commonly reply 204 with no body; only parse JSON when
      // there is actually a body, so an empty response resolves cleanly instead
      // of throwing "Unexpected end of JSON input".
      const text = await res.text();
      const data = text ? JSON.parse(text) : undefined;
      return { data };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { data: undefined, error: errorMessage };
    }
  }

  async post<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    try {
      const res = await this.send(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok)
        return {
          data: undefined,
          error: await readErrorMessage(res, `POST ${path}`),
          status: res.status,
        };
      const data = await res.json();
      return { data };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { data: undefined, error: errorMessage };
    }
  }

  async put<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    try {
      const res = await this.send(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok)
        return {
          data: undefined,
          error: await readErrorMessage(res, `PUT ${path}`),
          status: res.status,
        };
      const data = await res.json();
      return { data };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { data: undefined, error: errorMessage };
    }
  }

  async patch<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    try {
      const res = await this.send(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        return {
          data: undefined,
          error: await readErrorMessage(res, `PATCH ${path}`),
          status: res.status,
        };
      }
      const data = await res.json();
      return { data };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { data: undefined, error: errorMessage };
    }
  }
}
