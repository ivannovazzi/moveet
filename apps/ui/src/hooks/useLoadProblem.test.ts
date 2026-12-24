import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import client from "@/utils/client";
import { LOAD_PATIENCE_MS, LOAD_PROBE_MS, useLoadProblem } from "./useLoadProblem";

vi.mock("@/utils/client", () => ({ default: { getStatus: vi.fn() } }));

const getStatus = vi.mocked(client.getStatus);
const up = () => getStatus.mockResolvedValue({ data: undefined } as never);
const down = () => getStatus.mockResolvedValue({ data: undefined, error: "Failed to fetch" });
const listening = vi.fn<typeof fetch>();

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", listening);
  listening.mockRejectedValue(new TypeError("Failed to fetch"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("useLoadProblem", () => {
  it("says nothing while the load is still within its patience", async () => {
    down();
    const { result } = renderHook(() => useLoadProblem(true, vi.fn()));
    await pass(LOAD_PATIENCE_MS - 1);
    expect(result.current.problem).toBeNull();
  });

  it("reports a simulator that does not answer", async () => {
    down();
    const { result } = renderHook(() => useLoadProblem(true, vi.fn()));
    await pass(LOAD_PATIENCE_MS);
    expect(result.current.problem).toBe("unreachable");
  });

  it("treats a request that never settles as unreachable", async () => {
    getStatus.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useLoadProblem(true, vi.fn()));
    await pass(LOAD_PATIENCE_MS);
    expect(result.current.problem).toBe("unreachable");
  });

  it("tells a refused origin from a dead server", async () => {
    // The browser hides the answer from the page, but something did answer.
    down();
    listening.mockResolvedValue({ type: "opaque" } as Response);
    const { result } = renderHook(() => useLoadProblem(true, vi.fn()));
    await pass(LOAD_PATIENCE_MS);
    expect(result.current.problem).toBe("blocked");
  });

  it("reports a missing token as such", async () => {
    getStatus.mockResolvedValue({ data: undefined, error: "Unauthorized", status: 401 });
    const { result } = renderHook(() => useLoadProblem(true, vi.fn()));
    await pass(LOAD_PATIENCE_MS);
    expect(result.current.problem).toBe("unauthorized");
  });

  it("calls a load slow, not broken, when the simulator answers", async () => {
    up();
    const onRecovered = vi.fn();
    const { result } = renderHook(() => useLoadProblem(true, onRecovered));
    await pass(LOAD_PATIENCE_MS);
    expect(result.current.problem).toBe("slow");
    expect(onRecovered).not.toHaveBeenCalled();
  });

  it("recovers by itself once the simulator comes up", async () => {
    down();
    const onRecovered = vi.fn();
    renderHook(() => useLoadProblem(true, onRecovered));
    await pass(LOAD_PATIENCE_MS);
    expect(onRecovered).not.toHaveBeenCalled();

    up();
    await pass(LOAD_PROBE_MS);
    expect(onRecovered).toHaveBeenCalledOnce();
  });

  it("checks at once on Retry, without waiting for the next probe", async () => {
    down();
    const onRecovered = vi.fn();
    const { result } = renderHook(() => useLoadProblem(true, onRecovered));
    await pass(LOAD_PATIENCE_MS);

    up();
    await act(async () => result.current.retry());
    expect(onRecovered).toHaveBeenCalledOnce();
  });

  it("does nothing once loaded", async () => {
    down();
    const { result } = renderHook(() => useLoadProblem(false, vi.fn()));
    await pass(LOAD_PATIENCE_MS * 4);
    expect(getStatus).not.toHaveBeenCalled();
    expect(result.current.problem).toBeNull();
  });
});
