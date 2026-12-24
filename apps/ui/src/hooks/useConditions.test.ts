import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useConditions } from "./useConditions";
import client from "@/utils/client";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import { toast } from "@/lib/toast";
import type { ConditionDTO } from "@moveet/shared-types";

vi.mock("@/utils/client", () => ({
  default: {
    getConditions: vi.fn(),
    createCondition: vi.fn(),
    removeCondition: vi.fn(),
    clearConditions: vi.fn(),
    onConditions: vi.fn(),
    offConditions: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
  },
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function condition(overrides: Partial<ConditionDTO> = {}): ConditionDTO {
  return {
    id: "c1",
    target: { vehicleIds: ["7"] },
    park: {},
    state: "active",
    startsAt: 0,
    ...overrides,
  };
}

/** The handler the hook registered on the conditions channel. */
function pushed(): (list: ConditionDTO[]) => void {
  return vi.mocked(client.onConditions).mock.calls.at(-1)![0];
}

describe("useConditions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.getConditions).mockResolvedValue({ data: [condition()] });
    vi.mocked(client.createCondition).mockResolvedValue({ data: condition({ id: "c2" }) });
    vi.mocked(client.removeCondition).mockResolvedValue({ data: undefined });
    vi.mocked(client.clearConditions).mockResolvedValue({ data: { removed: 2 } });
  });

  afterEach(() => {
    resetSimulatedTime();
    vi.useRealTimers();
  });

  it("loads a snapshot, then takes the whole list from every frame", async () => {
    const { result } = renderHook(() => useConditions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.conditions.map((c) => c.id)).toEqual(["c1"]);

    act(() => pushed()([condition({ id: "c3" }), condition({ id: "c4" })]));
    expect(result.current.conditions.map((c) => c.id)).toEqual(["c3", "c4"]);
  });

  it("refetches on reconnect, since frames sent while down are lost", async () => {
    renderHook(() => useConditions());
    await waitFor(() => expect(client.getConditions).toHaveBeenCalledTimes(1));
    const onConnect = vi.mocked(client.onConnect).mock.calls.at(-1)![0];
    act(() => onConnect());
    expect(client.getConditions).toHaveBeenCalledTimes(2);
  });

  it("unsubscribes on unmount", () => {
    const { unmount } = renderHook(() => useConditions());
    unmount();
    expect(client.offConditions).toHaveBeenCalled();
    expect(client.offConnect).toHaveBeenCalled();
  });

  it("creates a condition and shows it before the broadcast", async () => {
    const { result } = renderHook(() => useConditions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    let created: ConditionDTO | null = null;
    await act(async () => {
      created = await result.current.create({ target: { all: true }, park: {} });
    });
    expect(created).toMatchObject({ id: "c2" });
    expect(result.current.conditions.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("surfaces a refused create verbatim", async () => {
    vi.mocked(client.createCondition).mockResolvedValue({
      data: undefined,
      error: 'Condition "x" already exists',
      status: 409,
    });
    const { result } = renderHook(() => useConditions());
    await act(async () => {
      await result.current.create({ id: "x", target: { all: true }, park: {} });
    });
    expect(result.current.error).toBe('Condition "x" already exists');
    expect(toast.error).toHaveBeenCalledWith('Condition "x" already exists');
  });

  it("treats a 404 on remove as already ended", async () => {
    vi.mocked(client.removeCondition).mockResolvedValue({
      data: undefined,
      error: "No condition",
      status: 404,
    });
    const { result } = renderHook(() => useConditions());
    await waitFor(() => expect(result.current.conditions).toHaveLength(1));
    let ok = false;
    await act(async () => {
      ok = await result.current.remove("c1");
    });
    expect(ok).toBe(true);
    expect(result.current.conditions).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("clears every condition", async () => {
    const { result } = renderHook(() => useConditions());
    await waitFor(() => expect(result.current.conditions).toHaveLength(1));
    await act(async () => {
      await result.current.clear();
    });
    expect(result.current.conditions).toEqual([]);
    expect(toast.success).toHaveBeenCalledWith("Cleared 2 conditions");
  });

  it("follows the simulator's timeline: frozen while stopped, faster above 1x", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(500_000);
    const reading = (timeline: number, speedMultiplier: number) =>
      ({ timeline, speedMultiplier, currentTime: "", hour: 7, timeOfDay: "midday" }) as const;
    vi.mocked(client.getConditions).mockResolvedValue({
      data: [condition({ state: "scheduled", startsAt: 61_000 })],
    });
    const { result } = renderHook(() => useConditions());
    await act(async () => anchorSimulatedTime(reading(1_000, 1), false));
    expect(result.current.clock).toBe(1_000);

    await act(async () => vi.advanceTimersByTime(120_000));
    expect(result.current.clock).toBeLessThan(61_000);

    await act(async () => anchorSimulatedTime(reading(1_000, 10), true));
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(result.current.clock).toBeLessThan(61_000);
    await act(async () => vi.advanceTimersByTime(1_100));
    expect(result.current.clock).toBeGreaterThanOrEqual(61_000);
  });

  it("ticks its clock when a delayed condition starts on its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(1_000);
    vi.mocked(client.getConditions).mockResolvedValue({
      data: [condition({ state: "scheduled", startsAt: 6_000 })],
    });
    const { result } = renderHook(() => useConditions());
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.clock;
    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });
    expect(result.current.clock).toBeGreaterThan(before);
    expect(result.current.clock).toBeGreaterThanOrEqual(6_000);
  });
});
