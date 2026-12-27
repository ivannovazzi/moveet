import type { ApiResponse } from "@/types";
import { config } from "./config";
import { describeError, readErrorMessage, request } from "./request";

const REQUEST_TIMEOUT = 30_000;

/**
 * For what can rightly take minutes on a big city or a large fleet: the network
 * downloads, placing or routing every vehicle, closing or opening a recording,
 * and building a scenario. As long as a map switch gets (see `mapsClient`).
 */
const LONG_REQUEST_TIMEOUT = 180_000;
const LONG_REQUESTS =
  /^(GET \/(network|roads|pois)|POST \/(start|reset|direction|recording\/stop|replay\/start|scenarios\/(start|convert|load(\/.+)?)))$/;

const JSON_HEADERS = { "Content-Type": "application/json" };

export class HttpClient {
  constructor(
    private baseUrl: string,
    private token: string = config.apiToken
  ) {}

  /** Sends to the base URL, with the API token when one is configured. Never throws. */
  private async send<T>(
    method: string,
    path: string,
    init: RequestInit | undefined,
    read: (res: Response) => Promise<T | undefined>
  ): Promise<ApiResponse<T>> {
    const label = `${method} ${path}`;
    const timeout = LONG_REQUESTS.test(label) ? LONG_REQUEST_TIMEOUT : REQUEST_TIMEOUT;
    const withToken = this.token
      ? { ...init, headers: { ...init?.headers, Authorization: `Bearer ${this.token}` } }
      : init;
    try {
      return await request<ApiResponse<T>>(
        `${this.baseUrl}${path}`,
        withToken,
        timeout,
        async (res) => {
          if (!res.ok) {
            return {
              data: undefined,
              error: await readErrorMessage(res, label),
              status: res.status,
            };
          }
          return { data: await read(res) };
        }
      );
    } catch (error: unknown) {
      return { data: undefined, ...describeError(error, label) };
    }
  }

  private sendJson<T>(method: string, path: string, body: unknown): Promise<ApiResponse<T>> {
    const init = { method, headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined };
    return this.send<T>(method, path, init, (res) => res.json());
  }

  async get<T>(path: string): Promise<ApiResponse<T>> {
    // 204: there is nothing to return, and that is the answer.
    return this.send<T>("GET", path, undefined, async (res) =>
      res.status === 204 ? undefined : res.json()
    );
  }

  async delete<T>(path: string): Promise<ApiResponse<T>> {
    // DELETE endpoints commonly reply 204 with no body; only parse JSON when
    // there is actually a body, so an empty response resolves cleanly instead
    // of throwing "Unexpected end of JSON input".
    return this.send<T>("DELETE", path, { method: "DELETE" }, async (res) => {
      const text = await res.text();
      return text ? JSON.parse(text) : undefined;
    });
  }

  async post<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    return this.sendJson<TReturn>("POST", path, body);
  }

  async put<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    return this.sendJson<TReturn>("PUT", path, body);
  }

  async patch<TBody, TReturn = void>(path: string, body?: TBody): Promise<ApiResponse<TReturn>> {
    return this.sendJson<TReturn>("PATCH", path, body);
  }
}
