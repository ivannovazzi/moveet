import { act, renderHook } from "@testing-library/react";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleMapStatus, resetMapRevision } from "@/data/mapRevision";
import { toast } from "@/lib/toast";
import client from "@/utils/client";
import type { MapStatusPayload } from "@/utils/wsTypes";
import { useGeofenceManager } from "./useGeofenceManager";

vi.mock("@/utils/client", () => ({
  default: {
    getGeofences: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
    onGeofenceEvent: vi.fn(),
    offGeofenceEvent: vi.fn(),
    onGeofences: vi.fn(),
    offGeofences: vi.fn(),
    createGeofence: vi.fn(),
    deleteGeofence: vi.fn(),
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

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

describe("useGeofenceManager and other clients", () => {
  /** What the simulator broadcasts whenever a zone is created, edited or removed. */
  const broadcast = (fences: GeoFence[]) =>
    act(() => vi.mocked(client.onGeofences).mock.calls[0][0](fences));

  it("lists the zones another client made", async () => {
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [] });
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(client.getGeofences).toHaveBeenCalled());
    broadcast([fence]);
    expect(result.current.fences).toEqual([fence]);
  });

  it("lists its own new zone once, although the broadcast came first", async () => {
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [] });
    vi.mocked(client.createGeofence).mockResolvedValue({ data: fence });
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(client.getGeofences).toHaveBeenCalled());
    broadcast([fence]);
    await act(async () => result.current.onCreateZone({} as never));
    expect(result.current.fences).toEqual([fence]);
  });

  it("does not bring back a zone that somebody else deleted first", async () => {
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [fence] });
    vi.mocked(client.deleteGeofence).mockResolvedValue({
      data: undefined,
      error: "Zone not found",
      status: 404,
    } as never);
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));
    await act(() => result.current.onFenceDelete("g1"));
    expect(result.current.fences).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("useGeofenceManager after a map switch", () => {
  const active = (id: string) =>
    act(async () => {
      handleMapStatus({ status: "active", map: { id } } as MapStatusPayload);
    });

  it("drops the old map's zones, crossings, selection and drawing", async () => {
    resetMapRevision();
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [fence] });
    const onExitDrawing = vi.fn();
    const { result } = renderHook(() =>
      useGeofenceManager({ drawingActive: true, onEnterDrawing: vi.fn(), onExitDrawing })
    );
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));
    await active("nairobi");
    const crossing = { fenceId: "g1", vehicleId: "v1", event: "enter" } as GeoFenceEvent;
    act(() => vi.mocked(client.onGeofenceEvent).mock.calls[0][0](crossing));
    act(() => result.current.onSelectFence("g1"));
    expect(result.current.alerts).toHaveLength(1);

    vi.mocked(client.getGeofences).mockResolvedValue({ data: [] });
    await active("lisbon");
    expect(client.getGeofences).toHaveBeenCalledTimes(2);
    expect(result.current.fences).toEqual([]);
    expect(result.current.alerts).toEqual([]);
    expect(result.current.selectedFenceId).toBeUndefined();
    expect(onExitDrawing).toHaveBeenCalledOnce();
  });
});
