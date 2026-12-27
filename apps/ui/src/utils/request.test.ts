import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failureText, request, RequestTimeoutError } from "./request";

const text = (res: Response) => res.text();

/** A `fetch` that answers only by being aborted, like a server that hangs. */
function hang() {
  const fetchMock = vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const { signal } = init!;
        if (signal!.aborted) reject(signal!.reason);
        signal!.addEventListener("abort", () => reject(signal!.reason));
      })
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return () => fetchMock.mock.calls[0][1]!.signal!;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("request", () => {
  it("answers with what was read, and leaves no timer behind", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("hello"));
    expect(await request("http://sim/a", { method: "POST" }, 1000, text)).toBe("hello");
    expect(fetch).toHaveBeenCalledExactlyOnceWith("http://sim/a", {
      method: "POST",
      signal: expect.any(AbortSignal),
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes a network failure on, and leaves no timer behind", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(request("http://sim/a", undefined, 1000, text)).rejects.toThrow("Failed to fetch");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts the request once the time is up", async () => {
    const signal = hang();
    const failed = expect(request("http://sim/a", undefined, 1000, text)).rejects.toMatchObject({
      name: "RequestTimeoutError",
      message: "request timed out",
      unconfirmed: false,
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(signal().aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal().aborted).toBe(true);
    await failed;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("counts the time it takes to read the body", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("x"));
    const signal = () => vi.mocked(fetch).mock.calls[0][1]!.signal!;
    const slowBody = () =>
      new Promise<string>((_resolve, reject) => {
        signal().addEventListener("abort", () => reject(signal().reason));
      });
    const failed = expect(
      request("http://sim/a", undefined, 1000, slowBody)
    ).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
  });

  it("does not say that a change failed when nobody answered", async () => {
    hang();
    const failed = expect(
      request("http://sim/a", { method: "DELETE" }, 1000, text)
    ).rejects.toMatchObject({
      message: "request timed out; it may still have been carried out",
      unconfirmed: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
  });

  it("lets the caller abort, which is not a timeout", async () => {
    const signal = hang();
    const caller = new AbortController();
    const failed = expect(
      request("http://sim/a", { signal: caller.signal }, 1000, text)
    ).rejects.toMatchObject({ name: "AbortError" });
    caller.abort();
    await failed;
    expect(signal().aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still times out when the caller has a signal of its own", async () => {
    hang();
    const { signal } = new AbortController();
    const failed = expect(request("http://sim/a", { signal }, 1000, text)).rejects.toBeInstanceOf(
      RequestTimeoutError
    );
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
  });
});

describe("failureText", () => {
  it("puts what failed before the reason, unless it may have worked", () => {
    expect(failureText("Failed to save: ", { error: "disk full" })).toBe(
      "Failed to save: disk full"
    );
    expect(
      failureText("Failed to save: ", { error: "POST /a: timed out", unconfirmed: true })
    ).toBe("POST /a: timed out");
  });
});
