import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./adapterClient";
import type { HealthResponse } from "./adapterClient";
import { useAdapterConfig } from "./useAdapterConfig";

vi.mock("./adapterClient", () => ({ getHealth: vi.fn(), getConfig: vi.fn() }));
vi.mock("@/utils/client", () => ({ default: { reset: vi.fn() } }));

const HEALTH: HealthResponse = {
  source: null,
  sinks: [],
  availableSources: [],
  availableSinks: [],
};

const minutes = (n: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(n * 60_000)));
const asked = () => vi.mocked(api.getHealth).mock.calls.length;

describe("useAdapterConfig", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(api.getHealth).mockRejectedValue(new TypeError("Failed to fetch"));
    vi.mocked(api.getConfig).mockRejectedValue(new TypeError("Failed to fetch"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks less and less while there is no adapter", async () => {
    renderHook(() => useAdapterConfig(false));
    await minutes(10);
    // Every 30 s would be 21 by now.
    expect(asked()).toBeLessThanOrEqual(6);
    const before = asked();
    await minutes(30);
    expect(asked() - before).toBeGreaterThan(0);
  });

  it("reports no adapter without calling it an error", async () => {
    const { result } = renderHook(() => useAdapterConfig(true));
    await minutes(1);
    expect(result.current.missing).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("does call it an error when an adapter that was there stops answering", async () => {
    vi.mocked(api.getHealth).mockResolvedValueOnce(HEALTH);
    const { result } = renderHook(() => useAdapterConfig(false));
    await minutes(0);
    expect(result.current.missing).toBe(false);
    await minutes(1);
    expect(result.current.error).toBe("The adapter does not answer.");
    expect(result.current.missing).toBe(false);
  });

  it("asks at once when told to", async () => {
    const { result } = renderHook(() => useAdapterConfig(false));
    await minutes(10);
    vi.mocked(api.getHealth).mockResolvedValue(HEALTH);
    const before = asked();
    await act(async () => result.current.retry());
    expect(asked()).toBe(before + 1);
    expect(result.current.health).toEqual(HEALTH);
    expect(result.current.missing).toBe(false);
  });
});
