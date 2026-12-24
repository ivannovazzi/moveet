import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import client from "@/utils/client";
import { useClock } from "./useClock";

vi.mock("@/utils/client", () => ({
  default: { getClock: vi.fn(), setClock: vi.fn(), onClock: vi.fn(), offClock: vi.fn() },
}));

const at = (currentTime: string) => ({
  data: { currentTime, speedMultiplier: 3600, hour: 7, timeOfDay: "morning_rush" as const },
});
const SEVEN = "2026-01-05T07:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(client.getClock).mockResolvedValue(at(SEVEN));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useClock", () => {
  it("stands still while the simulation is paused", async () => {
    const { result } = renderHook(() => useClock(false));
    await pass(3000);
    expect(result.current.clock.currentTime).toBe(SEVEN);
  });

  it("runs with the simulation, and takes the simulator's time when it pauses", async () => {
    const { result, rerender } = renderHook(({ running }) => useClock(running), {
      initialProps: { running: true },
    });
    await pass(0);
    await pass(2000);
    expect(result.current.clock.currentTime).toBe("2026-01-05T09:00:00.000Z");

    // The local count is an estimate; the stopped clock should be the real one.
    vi.mocked(client.getClock).mockResolvedValue(at("2026-01-05T08:55:00.000Z"));
    rerender({ running: false });
    await pass(5000);
    expect(result.current.clock.currentTime).toBe("2026-01-05T08:55:00.000Z");
  });
});
