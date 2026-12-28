import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSubscribeFilter } from "./useSubscribeFilter";
import { startFollowing, stopFollowing } from "@/components/Map/follow";
import { nextCoverage } from "@/lib/viewportCoverage";
import client from "@/utils/client";
import {
  resetSignalsStore,
  setSignalsWanted,
  useSignalsSubscribed,
} from "@/Map/Signals/signalsStore";
import type { BoundingBox } from "@moveet/shared-types";

vi.mock("@/utils/client", () => ({
  default: {
    subscribe: vi.fn(),
    onConnectionStateChange: vi.fn(() => () => {}),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => resetSignalsStore());
  act(() => stopFollowing());
  vi.useRealTimers();
});

/** What is asked for with nothing asked for before. */
const around = (view: BoundingBox) => ({ bbox: nextCoverage(null, view), outside: true });

/** The connection drops and comes back. */
function reconnect(): void {
  const listener = vi.mocked(client.onConnectionStateChange).mock.lastCall?.[0];
  act(() => {
    listener?.({ state: "reconnecting", attempt: 0, maxAttempts: 10 });
    listener?.({ state: "connected", attempt: 0, maxAttempts: 10 });
  });
}

describe("useSubscribeFilter", () => {
  it("sends null when no filters are active", () => {
    renderHook(() => useSubscribeFilter(null));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(null);
  });

  it("asks for the whole map while something adds up all moves", () => {
    const view = { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };
    const { rerender } = renderHook(({ whole }) => useSubscribeFilter(view, whole), {
      initialProps: { whole: false },
    });
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(around(view));
    rerender({ whole: true });
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(null);
  });

  it("asks for signal changes only while the signals are shown", () => {
    renderHook(() => useSubscribeFilter(null));
    const answered = renderHook(() => useSignalsSubscribed());
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(null);
    expect(answered.result.current).toBe(0);

    act(() => setSignalsWanted(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ signals: true });
    // The layer reads the current states once its changes are on the way.
    expect(answered.result.current).toBe(1);

    act(() => setSignalsWanted(false));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(null);
  });

  it("has the signals read again after a reconnect, and not each time the map moves", () => {
    const at = (minLat: number): BoundingBox => ({ minLat, maxLat: 1, minLng: 0, maxLng: 1 });
    const answered = renderHook(() => useSignalsSubscribed());
    const { rerender } = renderHook(({ bbox }) => useSubscribeFilter(bbox), {
      initialProps: { bbox: at(0) },
    });
    act(() => setSignalsWanted(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(answered.result.current).toBe(1);

    rerender({ bbox: at(-2) });
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ ...around(at(-2)), signals: true });
    expect(answered.result.current).toBe(1);

    reconnect();
    act(() => void vi.advanceTimersByTime(200));
    expect(answered.result.current).toBe(2);
  });

  it("asks for the vehicle the map follows by name, wherever that is", () => {
    const view: BoundingBox = { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };
    renderHook(() => useSubscribeFilter(view));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(around(view));

    act(() => startFollowing("v7"));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ ...around(view), follow: "v7" });

    act(() => stopFollowing());
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(around(view));
  });

  it("sends the filter again after a reconnect, which the server starts without one", () => {
    const view: BoundingBox = { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };
    renderHook(() => useSubscribeFilter(view));
    act(() => void vi.advanceTimersByTime(200));
    vi.mocked(client.subscribe).mockClear();

    reconnect();
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenCalledExactlyOnceWith(around(view));
  });

  it("keeps asking while the map keeps moving", () => {
    const at = (minLng: number): BoundingBox => ({
      minLat: 0,
      maxLat: 1,
      minLng,
      maxLng: minLng + 1,
    });
    const { rerender } = renderHook(({ bbox }) => useSubscribeFilter(bbox), {
      initialProps: { bbox: at(0) },
    });
    act(() => void vi.advanceTimersByTime(200));
    // One screen a second for three seconds, never at rest.
    for (let frame = 1; frame <= 180; frame++) {
      const minLng = frame / 60;
      rerender({ bbox: at(minLng) });
      act(() => void vi.advanceTimersByTime(1000 / 60));
      const asked = vi.mocked(client.subscribe).mock.lastCall?.[0]?.bbox;
      expect(asked?.maxLng).toBeGreaterThan(minLng + 1);
    }
    // And yet only now and then.
    expect(vi.mocked(client.subscribe).mock.calls.length).toBeLessThan(15);
  });

  it("sends bbox filter when bbox is provided", () => {
    const bbox: BoundingBox = {
      minLat: -1.35,
      maxLat: -1.25,
      minLng: 36.75,
      maxLng: 36.85,
    };

    renderHook(() => useSubscribeFilter(bbox));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(around(bbox));
  });

  it("re-sends when bbox changes", () => {
    const bbox1: BoundingBox = {
      minLat: -1.35,
      maxLat: -1.25,
      minLng: 36.75,
      maxLng: 36.85,
    };
    const bbox2: BoundingBox = {
      minLat: -1.3,
      maxLat: -1.2,
      minLng: 37.8,
      maxLng: 37.9,
    };

    const { rerender } = renderHook(
      ({ bbox }: { bbox: BoundingBox | null }) => useSubscribeFilter(bbox),
      { initialProps: { bbox: bbox1 as BoundingBox | null } }
    );

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(around(bbox1));

    vi.clearAllMocks();
    rerender({ bbox: bbox2 });

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(around(bbox2));
  });
});
