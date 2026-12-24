import { act, renderHook } from "@testing-library/react";
import type { GeoFence } from "@moveet/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import client from "@/utils/client";
import { useGeofenceManager } from "./useGeofenceManager";

vi.mock("@/utils/client", () => ({
  default: {
    getGeofences: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
    onGeofenceEvent: vi.fn(),
    offGeofenceEvent: vi.fn(),
  },
}));

const fence = { id: "g1", name: "Zone", active: true } as GeoFence;
const useManager = () =>
  useGeofenceManager({ drawingActive: false, onEnterDrawing: vi.fn(), onExitDrawing: vi.fn() });

beforeEach(() => vi.clearAllMocks());

describe("useGeofenceManager after a simulator restart", () => {
  it("drops what the restarted simulator no longer has", async () => {
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [fence] });
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));

    const connect = vi.mocked(client.onConnect).mock.calls[0][0];
    act(() => connect()); // the page's first connection
    expect(client.getGeofences).toHaveBeenCalledTimes(1);

    vi.mocked(client.getGeofences).mockResolvedValue({ data: [] });
    await act(async () => connect());
    expect(result.current.fences).toEqual([]);
  });
});
