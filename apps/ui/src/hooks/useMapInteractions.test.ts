import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { DispatchFlow } from "./useDispatchFlow";
import { DispatchState } from "./useDispatchState";
import { createPOI, createRoad, createVehicle } from "@/test/mocks/types";

vi.mock("@/utils/client", () => ({
  default: { findNode: vi.fn(), findRoad: vi.fn(), batchDirection: vi.fn() },
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { useMapInteractions } from "./useMapInteractions";

const findNode = vi.mocked(client.findNode);
const batchDirection = vi.mocked(client.batchDirection);
const HERE = [36.8, -1.3] as [number, number];

function setup(selectedVehicleId?: string, dispatchState = DispatchState.BROWSE) {
  const onUnselectVehicle = vi.fn();
  const onSelectVehicle = vi.fn();
  const onToggleVehicleForDispatch = vi.fn();
  const vehicles = ["v1", "v2", "v3"].map((id, i) => createVehicle({ id, name: `Truck-${i + 1}` }));
  const { result } = renderHook(() =>
    useMapInteractions({
      dispatch: {
        dispatchState,
        onToggleVehicleForDispatch,
        assignments: [],
        selectedForDispatch: [],
      } as unknown as DispatchFlow,
      vehicles,
      selectedVehicleId,
      onSelectVehicle,
      onUnselectVehicle,
      createIncidentAtPosition: vi.fn(),
    })
  );
  const rightClick = () =>
    act(() =>
      result.current.onMapContextClick(
        { preventDefault: () => {}, clientX: 10, clientY: 20 } as React.MouseEvent,
        HERE
      )
    );
  return { result, onSelectVehicle, onToggleVehicleForDispatch, onUnselectVehicle, rightClick };
}

const sentIds = () => batchDirection.mock.calls.flatMap(([body]) => body.map((b) => b.id));

beforeEach(() => {
  vi.clearAllMocks();
  findNode.mockResolvedValue({ data: HERE });
  batchDirection.mockImplementation(
    async (body) =>
      ({
        data: {
          status: "direction",
          results: body.map(({ id }) => ({ vehicleId: id, status: "ok" })),
        },
      }) as never
  );
});

describe("clicking a vehicle", () => {
  it("selects it while browsing, and among the results of a dispatch", () => {
    for (const state of [DispatchState.BROWSE, DispatchState.RESULTS]) {
      const { result, onSelectVehicle, onToggleVehicleForDispatch } = setup(undefined, state);
      act(() => result.current.onVehicleClick("v2"));
      expect(onSelectVehicle).toHaveBeenCalledWith("v2");
      expect(onToggleVehicleForDispatch).not.toHaveBeenCalled();
    }
  });

  it("puts it in the dispatch that is being made, without selecting it", () => {
    for (const state of [DispatchState.SELECT, DispatchState.ROUTE]) {
      const { result, onSelectVehicle, onToggleVehicleForDispatch } = setup(undefined, state);
      act(() => result.current.onVehicleClick("v2"));
      expect(onToggleVehicleForDispatch).toHaveBeenCalledWith("v2");
      expect(onSelectVehicle).not.toHaveBeenCalled();
    }
  });

  it("does nothing while the dispatch is on its way", () => {
    const { result, onSelectVehicle, onToggleVehicleForDispatch } = setup(
      undefined,
      DispatchState.DISPATCH
    );
    act(() => result.current.onVehicleClick("v2"));
    expect(onSelectVehicle).not.toHaveBeenCalled();
    expect(onToggleVehicleForDispatch).not.toHaveBeenCalled();
  });
});

describe("sending a vehicle to a point", () => {
  it("sends only the selected vehicle, says so, and keeps it selected", async () => {
    const { result, onUnselectVehicle, rightClick } = setup("v2");
    rightClick();
    await act(() => result.current.onPointDestinationSingleClick());

    expect(sentIds()).toEqual(["v2"]);
    expect(toast.success).toHaveBeenCalledWith("Truck-2 sent to this point");
    expect(onUnselectVehicle).not.toHaveBeenCalled();
    expect(result.current.contextMenuXY).toBeNull();
  });

  it("sends nothing when no vehicle is selected", async () => {
    const { result, rightClick } = setup();
    rightClick();
    await act(() => result.current.onPointDestinationSingleClick());
    expect(findNode).not.toHaveBeenCalled();
  });

  it("reports the reason when the simulator finds no route", async () => {
    batchDirection.mockResolvedValue({
      data: {
        status: "direction",
        results: [{ vehicleId: "v2", status: "error", error: "No route found" }],
      },
    });
    const { result, rightClick } = setup("v2");
    rightClick();
    await act(() => result.current.onPointDestinationSingleClick());

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Could not send Truck-2 to this point: No route found"
    );
  });
});

describe("the arrow in the search bar", () => {
  it("sends the selected vehicle, not the fleet, to the picked road", async () => {
    const { result } = setup("v1");
    act(() => result.current.setSelectedItem(createRoad({ name: "Moi Avenue" })));
    await act(() => result.current.onDestinationClick());

    expect(sentIds()).toEqual(["v1"]);
    expect(toast.success).toHaveBeenCalledWith("Truck-1 sent to Moi Avenue");
  });

  it("asks for a road near a place in map order", async () => {
    const { result } = setup("v1");
    act(() => result.current.setSelectedItem(createPOI({ coordinates: [-1.29, 36.82] })));
    await act(() => result.current.onDestinationClick());
    expect(findNode).toHaveBeenCalledWith([36.82, -1.29]);
  });

  it("sends nothing without a selected vehicle", async () => {
    const { result } = setup();
    act(() => result.current.setSelectedItem(createRoad()));
    await act(() => result.current.onDestinationClick());
    expect(findNode).not.toHaveBeenCalled();
  });

  it("does not send twice while the first request is still out", async () => {
    let answer: (value: { data: [number, number] }) => void = () => {};
    findNode.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = setup("v1");
    act(() => result.current.setSelectedItem(createRoad()));

    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.onDestinationClick();
    });
    expect(result.current.sending).toBe(true);
    await act(() => result.current.onDestinationClick());
    await act(async () => {
      answer({ data: HERE });
      await first;
    });

    expect(sentIds()).toEqual(["v1"]);
    expect(result.current.sending).toBe(false);
  });
});

describe("sending the whole fleet", () => {
  it("asks first, and sends nothing until it is confirmed", async () => {
    const { result, rightClick } = setup("v1");
    rightClick();
    act(() => result.current.onSendAllClick());

    expect(result.current.sendAllCount).toBe(3);
    expect(findNode).not.toHaveBeenCalled();

    await act(() => result.current.confirmSendAll());
    expect(sentIds()).toEqual(["v1", "v2", "v3"]);
    expect(toast.success).toHaveBeenCalledWith("3 vehicles sent to this point");
    expect(result.current.sendAllCount).toBeNull();
  });

  it("sends nothing when it is cancelled", () => {
    const { result, rightClick } = setup();
    rightClick();
    act(() => result.current.onSendAllClick());
    act(() => result.current.cancelSendAll());

    expect(result.current.sendAllCount).toBeNull();
    expect(batchDirection).not.toHaveBeenCalled();
  });

  it("stays open to try again when no vehicle could be sent", async () => {
    findNode.mockResolvedValue({ data: undefined, error: "Failed to fetch" });
    const { result, rightClick } = setup();
    rightClick();
    act(() => result.current.onSendAllClick());
    await act(() => result.current.confirmSendAll());

    expect(toast.error).toHaveBeenCalledWith(
      "0 of 3 vehicles sent to this point. 3 failed: Failed to fetch"
    );
    expect(result.current.sendAllCount).toBe(3);
  });
});

describe("finding the nearest road", () => {
  it("says so when the lookup fails", async () => {
    vi.mocked(client.findRoad).mockResolvedValue({ data: undefined, error: "Failed to fetch" });
    const { result, rightClick } = setup();
    rightClick();
    await act(() => result.current.onFindRoadClick());

    expect(toast.error).toHaveBeenCalledWith("Could not find the nearest road: Failed to fetch");
    expect(result.current.selectedItem).toBeNull();
  });
});
