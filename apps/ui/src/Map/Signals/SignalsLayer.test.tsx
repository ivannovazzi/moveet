import { act, render, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignalUpdate } from "@moveet/shared-types";

const { registered, ctx, client, handlers } = vi.hoisted(() => {
  const handlers: Record<string, ((payload?: unknown) => void) | undefined> = {};
  return {
    registered: {} as Record<string, { id: string; props: Record<string, unknown> }[]>,
    ctx: { zoom: 17 },
    handlers,
    client: {
      getSignals: vi.fn(),
      onSignals: vi.fn((fn: () => void) => {
        handlers.signals = fn;
      }),
      offSignals: vi.fn(),
      onReset: vi.fn((fn: () => void) => {
        handlers.reset = fn;
      }),
      offReset: vi.fn(),
      onConnectionStateChange: vi.fn((fn: (info: unknown) => void) => {
        handlers.connection = fn;
        return () => {};
      }),
    },
  };
});
vi.mock("@/utils/client", () => ({ default: client }));
vi.mock("@/components/Map/hooks", () => ({ useMapContext: () => ({ getZoom: () => ctx.zoom }) }));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: (typeof registered)[string]) => {
    registered[id] = layers;
  },
}));

import SignalsLayer, { MARKERS_MIN_ZOOM, SIGNALS_MIN_ZOOM } from "./SignalsLayer";
import {
  resetSignalsStore,
  signalsSubscribed,
  useSignalsStatus,
  useSignalsWanted,
} from "./signalsStore";

const answer = (model: string, state = "GR") => ({
  data: {
    model,
    timeline: 0,
    driveSide: "left",
    signals: [
      {
        id: "s1",
        position: [-1.3, 36.8],
        state,
        cycleSeconds: 60,
        offsetSeconds: 0,
        phases: [{ startSeconds: 0, greenSeconds: 40, amberSeconds: 3 }],
        approaches: [
          { edgeId: "-1.301,36.8--1.3,36.8", phase: 0, queue: 0, maxQueue: 0, roadWidthMeters: 9 },
        ],
      },
    ],
  },
});

/** The markers drawn from further out. */
const markers = () => registered["signal-markers"][0].props;
const markedAt = () =>
  (markers().data as { position: [number, number] }[]).map(({ position }) => position);
/** The colours of the heads drawn close in. */
function shown(): unknown[] {
  return registered["traffic-signals"].flatMap(({ props }) =>
    (props.data as unknown[]).map((head) => (props.getIcon as (h: unknown) => unknown)(head))
  );
}
const wanted = () => renderHook(() => useSignalsWanted()).result.current;
const status = () => renderHook(() => useSignalsStatus()).result.current;

beforeEach(() => {
  vi.clearAllMocks();
  act(() => resetSignalsStore());
  for (const id of Object.keys(registered)) delete registered[id];
  ctx.zoom = SIGNALS_MIN_ZOOM + 1;
  client.getSignals.mockResolvedValue(answer("realistic"));
});

describe("SignalsLayer", () => {
  it("draws a marker per signal from further out, without the live channel", async () => {
    ctx.zoom = SIGNALS_MIN_ZOOM - 0.1;
    await act(async () => void render(<SignalsLayer />));
    expect(markedAt()).toEqual([[36.8, -1.3]]);
    // Or a click on one would not reach the map.
    expect(markers().pickable).toBe(false);
    expect(shown()).toEqual([]);
    expect(status()).toBe("ready");
    expect(client.getSignals).toHaveBeenCalledTimes(1);
    expect(client.onSignals).not.toHaveBeenCalled();
    expect(wanted()).toBe(false);
  });

  it("draws no markers from too far out", async () => {
    ctx.zoom = MARKERS_MIN_ZOOM - 0.1;
    await act(async () => void render(<SignalsLayer />));
    expect(markedAt()).toEqual([]);
  });

  it("hands over between markers and heads, never both", async () => {
    vi.useFakeTimers();
    try {
      ctx.zoom = 14;
      const { rerender } = render(<SignalsLayer />);
      const zoomTo = async (zoom: number) => {
        ctx.zoom = zoom;
        await act(async () => rerender(<SignalsLayer />));
        const during = [markedAt(), shown()];
        await act(async () => vi.advanceTimersByTime(400));
        return { during, after: [markedAt(), shown()] };
      };
      await act(async () => {});
      expect(await zoomTo(SIGNALS_MIN_ZOOM)).toEqual({
        during: [[], ["green"]],
        after: [[], ["green"]],
      });
      expect(wanted()).toBe(true);

      client.getSignals.mockClear();
      expect(await zoomTo(15)).toEqual({ during: [[], []], after: [[[36.8, -1.3]], []] });
      expect(wanted()).toBe(false);
      // Where they are is known by now.
      expect(client.getSignals).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks where they are again after a reset and a lost connection", async () => {
    ctx.zoom = 14;
    client.getSignals.mockResolvedValue({ data: undefined });
    await act(async () => void render(<SignalsLayer />));
    expect(markedAt()).toEqual([]);

    client.getSignals.mockResolvedValue(answer("realistic"));
    await act(async () => {
      handlers.connection?.({ state: "disconnected" });
      handlers.connection?.({ state: "connected" });
    });
    expect(markedAt()).toHaveLength(1);

    client.getSignals.mockResolvedValue({ data: { ...answer("simple").data, signals: [] } });
    await act(async () => handlers.reset?.());
    expect(markedAt()).toEqual([]);
    expect(status()).toBe("simple");
  });

  it("draws the states it loads, then every change", async () => {
    await act(async () => void render(<SignalsLayer />));
    expect(wanted()).toBe(true);
    expect(status()).toBe("ready");
    expect(shown()).toEqual(["green"]);

    act(() => handlers.signals?.([["s1", "YR"]] satisfies SignalUpdate[]));
    expect(shown()).toEqual(["amber"]);
  });

  it("loads the states again once the channel is open, and after a reset", async () => {
    await act(async () => void render(<SignalsLayer />));
    client.getSignals.mockResolvedValue(answer("realistic", "RG"));
    await act(async () => signalsSubscribed());
    expect(shown()).toEqual(["red"]);

    client.getSignals.mockResolvedValue(answer("realistic", "GR"));
    await act(async () => handlers.reset?.());
    expect(shown()).toEqual(["green"]);
  });

  it("gives the channel up when it is switched off", async () => {
    const { unmount } = render(<SignalsLayer />);
    await act(async () => {});
    unmount();
    expect(wanted()).toBe(false);
    expect(client.offSignals).toHaveBeenCalledWith(handlers.signals);
  });

  it("says why there is nothing to see", async () => {
    client.getSignals.mockResolvedValue({
      data: { ...answer("simple").data, signals: [] },
    });
    const { unmount } = render(<SignalsLayer />);
    await act(async () => {});
    expect(status()).toBe("simple");
    unmount();

    client.getSignals.mockResolvedValue({ data: { ...answer("realistic").data, signals: [] } });
    await act(async () => void render(<SignalsLayer />));
    expect(status()).toBe("none");
  });
});
