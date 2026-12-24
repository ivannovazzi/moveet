import { act, render, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignalUpdate } from "@moveet/shared-types";

const { registered, ctx, client, handlers } = vi.hoisted(() => {
  const handlers: Record<string, ((payload?: unknown) => void) | undefined> = {};
  return {
    registered: { layers: [] as { id: string; props: Record<string, unknown> }[] },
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
    },
  };
});
vi.mock("@/utils/client", () => ({ default: client }));
vi.mock("@/components/Map/hooks", () => ({ useMapContext: () => ({ getZoom: () => ctx.zoom }) }));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (_id: string, layers: typeof registered.layers) => {
    registered.layers = layers;
  },
}));

import SignalsLayer, { SIGNALS_MIN_ZOOM } from "./SignalsLayer";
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
        phases: [],
        approaches: [
          { edgeId: "-1.301,36.8--1.3,36.8", phase: 0, queue: 0, maxQueue: 0, roadWidthMeters: 9 },
        ],
      },
    ],
  },
});

function shown(): unknown[] {
  return registered.layers.flatMap(({ props }) =>
    (props.data as unknown[]).map((head) => (props.getIcon as (h: unknown) => unknown)(head))
  );
}
const wanted = () => renderHook(() => useSignalsWanted()).result.current;
const status = () => renderHook(() => useSignalsStatus()).result.current;

beforeEach(() => {
  vi.clearAllMocks();
  act(() => resetSignalsStore());
  registered.layers = [];
  ctx.zoom = SIGNALS_MIN_ZOOM + 1;
  client.getSignals.mockResolvedValue(answer("realistic"));
});

describe("SignalsLayer", () => {
  it("asks for nothing and draws nothing from further out", async () => {
    ctx.zoom = SIGNALS_MIN_ZOOM - 0.1;
    await act(async () => void render(<SignalsLayer />));
    expect(client.getSignals).not.toHaveBeenCalled();
    expect(client.onSignals).not.toHaveBeenCalled();
    expect(wanted()).toBe(false);
    expect(registered.layers).toHaveLength(0);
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
