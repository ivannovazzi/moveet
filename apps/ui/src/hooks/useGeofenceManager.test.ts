import { act, renderHook } from "@testing-library/react";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleMapStatus, resetMapRevision } from "@/data/mapRevision";
import { announceWorldChange, type WorldChange } from "@/data/worldChange";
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

describe("useGeofenceManager alerts", () => {
  const cross = (vehicleId: string) =>
    act(() => vi.mocked(client.onGeofenceEvent).mock.calls[0][0]({ vehicleId } as GeoFenceEvent));
  const change = (what: WorldChange) => act(async () => announceWorldChange(what));

  beforeEach(() => void vi.mocked(client.getGeofences).mockResolvedValue({ data: [fence] }));

  it("go with the run they happened in, the zones stay", async () => {
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));
    cross("v1");
    await change("new-run");
    expect(result.current.alerts).toEqual([]);
    expect(result.current.fences).toEqual([fence]);
  });

  it("go with the zone they are about, whoever deletes it", async () => {
    const other = { ...fence, id: "g2" };
    vi.mocked(client.getGeofences).mockResolvedValue({ data: [fence, other] });
    vi.mocked(client.deleteGeofence).mockResolvedValue({ data: undefined } as never);
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(2));
    const enter = (fenceId: string) =>
      act(() => vi.mocked(client.onGeofenceEvent).mock.calls[0][0]({ fenceId } as GeoFenceEvent));
    const zones = () => result.current.alerts.map((alert) => alert.fenceId);
    enter("g1");
    // The next ones wait for the pace of the panel, and go as well.
    enter("g2");
    enter("g1");
    await act(() => result.current.onFenceDelete("g1"));
    expect(zones()).toEqual([]);
    await vi.waitFor(() => expect(zones()).toEqual(["g2"]));
    act(() => vi.mocked(client.onGeofences).mock.calls[0][0]([]));
    expect(zones()).toEqual([]);
  });

  it("stay when the zone could not be deleted", async () => {
    vi.mocked(client.deleteGeofence).mockResolvedValue({ error: "no", status: 500 } as never);
    const { result } = renderHook(() => useManager());
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));
    act(() =>
      vi.mocked(client.onGeofenceEvent).mock.calls[0][0]({ fenceId: "g1" } as GeoFenceEvent)
    );
    await act(() => result.current.onFenceDelete("g1"));
    expect(result.current.alerts).toHaveLength(1);
  });

  it("are the recorded ones during a replay, and the live ones again after it", async () => {
    const { result } = renderHook(() => useManager());
    const vehicles = () => result.current.alerts.map((alert) => alert.vehicleId);
    cross("live");
    await change("replay-started");
    cross("recorded");
    expect(vehicles()).toEqual(["recorded"]);
    await change("replay-ended");
    expect(vehicles()).toEqual(["live"]);
  });

  it("render once for a burst, newest first, and none is lost to a replay", async () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useManager();
    });
    await vi.waitFor(() => expect(result.current.fences).toHaveLength(1));
    const vehicles = () => result.current.alerts.map((alert) => alert.vehicleId);
    const before = renders;
    for (let i = 0; i < 30; i++) cross(`v${i}`);
    expect(renders).toBe(before + 1);
    await vi.waitFor(() => expect(vehicles()).toHaveLength(30));
    expect(renders).toBe(before + 2);
    expect(vehicles().slice(0, 2)).toEqual(["v29", "v28"]);

    cross("late");
    await change("replay-started");
    await change("replay-ended");
    expect(vehicles()[0]).toBe("late");
  });
});
