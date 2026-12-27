import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HttpClient } from "./httpClient";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const client = new HttpClient("http://localhost:5010");

beforeEach(() => {
  mockFetch.mockReset();
});

describe("HttpClient", () => {
  describe("get", () => {
    it("returns data on successful response", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: 1, name: "vehicle" }),
      });

      const result = await client.get("/vehicles");

      expect(mockFetch).toHaveBeenCalledWith("http://localhost:5010/vehicles", {
        signal: expect.any(AbortSignal),
      });
      expect(result).toEqual({ data: { id: 1, name: "vehicle" } });
      expect(result.error).toBeUndefined();
    });

    it("returns error when response is not ok", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        json: () => Promise.resolve({}),
      });

      const result = await client.get("/missing");

      expect(result.data).toBeUndefined();
      expect(result.error).toBe("GET /missing failed with status 404");
      expect(result.status).toBe(404);
    });

    it("takes 204 as an answer without data, not as a failure", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 204,
        json: () => Promise.reject(new SyntaxError("Unexpected end of JSON input")),
      });
      expect(await client.get("/directions/v1")).toEqual({ data: undefined });
    });

    it("carries the status of a refusal so a caller can tell 400 from 409", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 409,
        json: () => Promise.resolve({ error: 'Vehicle "5" is on a job; cancel it first' }),
      });

      const result = await client.post("/vehicles/5/relocate", { position: [0, 0] });

      expect(result).toEqual({
        data: undefined,
        error: 'Vehicle "5" is on a job; cancel it first',
        status: 409,
      });
    });

    it("has no status when there was no response at all", async () => {
      mockFetch.mockRejectedValue(new Error("Network error"));
      const result = await client.get("/vehicles");
      expect(result.status).toBeUndefined();
    });

    it("returns error on network failure", async () => {
      mockFetch.mockRejectedValue(new Error("Network error"));

      const result = await client.get("/vehicles");

      expect(result.data).toBeUndefined();
      expect(result.error).toBe("Network error");
    });
  });

  describe("delete", () => {
    it("resolves with undefined data on a 204 empty body (no error)", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 204,
        text: () => Promise.resolve(""),
      });

      const result = await client.delete("/heatzones/hz-1");

      expect(mockFetch).toHaveBeenCalledWith("http://localhost:5010/heatzones/hz-1", {
        method: "DELETE",
        signal: expect.any(AbortSignal),
      });
      expect(result).toEqual({ data: undefined });
      expect(result.error).toBeUndefined();
    });

    it("parses a JSON body when the delete endpoint returns one", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ status: "ok" })),
      });

      const result = await client.delete("/heatzones");

      expect(result).toEqual({ data: { status: "ok" } });
      expect(result.error).toBeUndefined();
    });

    it("returns error when response is not ok", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        text: () => Promise.resolve(""),
      });

      const result = await client.delete("/heatzones/hz-1");

      expect(result.data).toBeUndefined();
      expect(result.error).toBe("DELETE /heatzones/hz-1 failed with status 500");
    });
  });

  describe("post", () => {
    it("sends body and returns data on successful response", async () => {
      const body = { count: 5 };
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ started: true }),
      });

      const result = await client.post("/start", body);

      expect(mockFetch).toHaveBeenCalledWith("http://localhost:5010/start", {
        method: "POST",
        signal: expect.any(AbortSignal),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(result).toEqual({ data: { started: true } });
      expect(result.error).toBeUndefined();
    });

    it("sends request without body when body is undefined", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({}),
      });

      await client.post("/stop");

      expect(mockFetch).toHaveBeenCalledWith("http://localhost:5010/stop", {
        method: "POST",
        signal: expect.any(AbortSignal),
        headers: { "Content-Type": "application/json" },
        body: undefined,
      });
    });

    it("returns error when response is not ok", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        json: () => Promise.resolve({}),
      });

      const result = await client.post("/start", { count: 5 });

      expect(result.data).toBeUndefined();
      expect(result.error).toBe("POST /start failed with status 500");
    });

    it("returns error on network failure", async () => {
      mockFetch.mockRejectedValue(new Error("Connection refused"));

      const result = await client.post("/start", { count: 5 });

      expect(result.data).toBeUndefined();
      expect(result.error).toBe("Connection refused");
    });
  });
  describe("error bodies", () => {
    it("surfaces the server's error message over the status line", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: "Job JOB-0001 has already been picked up" }),
      });

      const result = await client.post("/jobs/j1/assign", { vehicleId: "v2" });

      expect(result.error).toBe("Job JOB-0001 has already been picked up");
    });

    it("appends validation details to the message", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: () =>
          Promise.resolve({
            error: "Validation failed",
            details: ["pickup is outside the road network bounds"],
          }),
      });

      const result = await client.post("/jobs", {});

      expect(result.error).toBe("Validation failed: pickup is outside the road network bounds");
    });

    it("falls back to the status line when the body carries no message", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 503, json: () => Promise.resolve({}) });

      const result = await client.get("/jobs");

      expect(result.error).toBe("GET /jobs failed with status 503");
    });

    it("falls back to the status line when the body is not JSON", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 502,
        json: () => Promise.reject(new Error("Unexpected token <")),
      });

      const result = await client.delete("/jobs/j1");

      expect(result.error).toBe("DELETE /jobs/j1 failed with status 502");
    });

    it("reports the server's message on a rejected PATCH", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: "intensity must be between 0 and 1" }),
      });

      const result = await client.patch("/heatzones/hz-1", { intensity: 5 });

      expect(result.error).toBe("intensity must be between 0 and 1");
    });

    it("reports the server's message on a rejected PUT", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: "maxDurationMs must be >= minDurationMs" }),
      });

      const result = await client.put("/faults/vehicles/v1", {});

      expect(result.error).toBe("maxDurationMs must be >= minDurationMs");
    });
  });

  describe("put", () => {
    it("sends a JSON body and returns the parsed response", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ enabled: true, vehicles: {} }),
      });

      const result = await client.put("/faults/vehicles/v1", { clockSkew: { offsetMs: 1000 } });

      expect(mockFetch).toHaveBeenCalledWith("http://localhost:5010/faults/vehicles/v1", {
        method: "PUT",
        signal: expect.any(AbortSignal),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clockSkew: { offsetMs: 1000 } }),
      });
      expect(result.data).toEqual({ enabled: true, vehicles: {} });
    });

    it("returns a transport failure as an error rather than throwing", async () => {
      mockFetch.mockRejectedValue(new Error("Network down"));

      const result = await client.put("/faults/vehicles/v1", {});

      expect(result.error).toBe("Network down");
      expect(result.data).toBeUndefined();
    });
  });

  describe("API token", () => {
    it("is sent on every method, next to the other headers", async () => {
      mockFetch.mockImplementation(async () => Response.json({}));
      const withToken = new HttpClient("http://localhost:5010", "tok-1");

      await withToken.get("/a");
      await withToken.post("/a", { x: 1 });
      await withToken.put("/a", { x: 1 });
      await withToken.patch("/a", { x: 1 });
      await withToken.delete("/a");

      expect(mockFetch).toHaveBeenCalledTimes(5);
      for (const [, init] of mockFetch.mock.calls) {
        expect(init.headers.Authorization).toBe("Bearer tok-1");
      }
      expect(mockFetch.mock.calls[1][1].headers["Content-Type"]).toBe("application/json");
    });
  });

  describe("timeout", () => {
    /** The signal of the request, which only ends by being aborted. */
    function hang(): AbortSignal[] {
      const signals: AbortSignal[] = [];
      mockFetch.mockImplementation(
        (_url: string, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            signals.push(signal!);
            signal!.addEventListener("abort", () => reject(signal!.reason));
          })
      );
      return signals;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("aborts a read that gets no answer, and returns an error", async () => {
      const signals = hang();
      const result = client.get("/vehicles");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await result).toEqual({
        data: undefined,
        error: "GET /vehicles: request timed out",
      });
      expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    });

    it("does not claim that a change failed, and does not send it again", async () => {
      const signals = hang();
      const result = client.post("/fleets", { name: "A" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await result).toEqual({
        data: undefined,
        error: "POST /fleets: request timed out; it may still have been carried out",
        unconfirmed: true,
      });
      expect(signals).toHaveLength(1);
    });

    it.each([
      ["GET", "/network"],
      ["POST", "/direction"],
      ["POST", "/recording/stop"],
      ["POST", "/scenarios/load/rush-hour.json"],
    ])("gives %s %s longer, as it can take minutes", async (method, path) => {
      const signals = hang();
      const result = method === "GET" ? client.get(path) : client.post(path);
      await vi.advanceTimersByTimeAsync(179_999);
      expect(signals[0].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[0].aborted).toBe(true);
      expect((await result).error).toContain("timed out");
    });

    it("clears the timer after an answer, a refusal and a failure", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
      mockFetch.mockRejectedValueOnce(new Error("Network error"));
      for (let i = 0; i < 3; i++) await client.get("/vehicles");
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
