import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import type { DispatchAssignment } from "@/types";
import { createVehicle } from "@/test/mocks/types";

const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
}));

// project: [lng,lat] -> [lng*100, lat*100]; unproject inverts it.
const mapEl = document.createElement("div");
const viewport = {
  project: ([lng, lat]: [number, number]) => [lng * 100, lat * 100],
  unproject: ([x, y]: [number, number]) => [x / 100, y / 100],
};
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({ viewport, getZoom: () => 12 }),
  useOverlay: () => ({ mapHTMLElement: mapEl }),
}));
vi.mock("@/lib/mapLabels", async (original) => ({
  ...(await original<typeof import("@/lib/mapLabels")>()),
  useVisibleLabels: () => new Set<string>(),
}));
vi.mock("@/hooks/useSentRoutes", () => ({ useSentRoutes: () => new Map() }));

import type { WaypointRef } from "@/hooks/useDispatchFlow";
import { firePointer } from "@/test/pointer";
import PendingDispatch from "../PendingDispatch";

const FINGER = { pointerType: "touch", pointerId: 7 } as const;
const SECOND_FINGER = { pointerType: "touch", pointerId: 8, isPrimary: false } as const;
const VEHICLES = [createVehicle({ id: "v1" }), createVehicle({ id: "v2" })];

/** Two vehicles sent to pixel (100,100), the first one on to (300,100). */
const PLANNED: DispatchAssignment[] = [
  {
    vehicleId: "v1",
    vehicleName: "Truck 1",
    waypoints: [{ position: [1, 1] }, { position: [1, 3] }],
  },
  { vehicleId: "v2", vehicleName: "Truck 2", waypoints: [{ position: [1, 1] }] },
];

let planned: DispatchAssignment[];
const removed = vi.fn();

function Plan() {
  const [assignments, setAssignments] = useState(PLANNED);
  planned = assignments;
  const move = (refs: WaypointRef[], lat: number, lng: number) =>
    setAssignments((prev) =>
      prev.map((a) => ({
        ...a,
        waypoints: a.waypoints.map((wp, i) =>
          refs.some((r) => r.vehicleId === a.vehicleId && r.waypointIndex === i)
            ? { ...wp, position: [lat, lng] as [number, number] }
            : wp
        ),
      }))
    );
  return (
    <PendingDispatch
      assignments={assignments}
      vehicles={VEHICLES}
      editable
      onMoveWaypointGroup={move}
      onRemoveWaypointGroup={removed}
    />
  );
}

/** Where the stops are, in pixels, one list per vehicle. */
const stops = () =>
  planned.map((a) => a.waypoints.map(({ position: [lat, lng] }) => [lng * 100, lat * 100]));
const START = [
  [
    [100, 100],
    [300, 100],
  ],
  [[100, 100]],
];
const litStops = () => {
  const layer = (
    registeredLayers.get("pending-dispatch") as { props: { [key: string]: unknown } }[]
  )
    .map(({ props }) => props)
    .find(({ id }) => id === "pending-dispatch-multi-markers")!;
  return (layer.data as { enlarged: boolean }[]).filter(({ enlarged }) => enlarged).length;
};

describe("PendingDispatch stops", () => {
  /** What deck.gl, inside the map, is told of a press. It pans on that. */
  const deckPress = vi.fn();
  const canvas = document.createElement("div");
  /** Each step on its own, so that the overlay is drawn again in between. */
  const fire = (
    ...args: Parameters<typeof firePointer> extends [unknown, ...infer R] ? R : never
  ) => act(() => void firePointer(canvas, ...args));
  const contextMenu = (clientX: number, clientY: number) =>
    act(
      () =>
        void canvas.dispatchEvent(
          new MouseEvent("contextmenu", { clientX, clientY, bubbles: true, cancelable: true })
        )
    );

  beforeEach(() => {
    registeredLayers.clear();
    deckPress.mockClear();
    removed.mockClear();
    document.body.append(mapEl);
    mapEl.replaceChildren(canvas);
    canvas.addEventListener("pointerdown", deckPress);
    render(<Plan />);
  });

  it.each(["mouse", "touch"] as const)("follow the %s all the way, not the map", (pointerType) => {
    fire("pointerdown", 100, 100, { pointerType });
    fire("pointermove", 130, 120, { pointerType });
    fire("pointermove", 160, 140, { pointerType });
    expect(litStops()).toBe(1);
    fire("pointerup", 160, 140, { pointerType });
    expect(stops()).toEqual([
      [
        [160, 140],
        [300, 100],
      ],
      [[160, 140]],
    ]);
    expect(deckPress).not.toHaveBeenCalled();

    fire("pointerdown", 200, 300, { pointerType });
    expect(deckPress).toHaveBeenCalledOnce();
  });

  it("are held by a finger beside them, which may tremble", () => {
    fire("pointerdown", 115, 112, FINGER);
    expect(deckPress).not.toHaveBeenCalled();
    fire("pointermove", 121, 116, FINGER);
    fire("pointerup", 121, 116, FINGER);
    expect(stops()).toEqual(START);
  });

  it.each([
    ["the touch is taken away", () => fire("pointercancel", 0, 0, FINGER)],
    ["a second finger comes down", () => fire("pointerdown", 200, 300, SECOND_FINGER)],
  ])("go back when %s", (_, interrupt) => {
    fire("pointerdown", 100, 100, FINGER);
    fire("pointermove", 130, 120, FINGER);
    fire("pointermove", 160, 140, FINGER);
    expect(stops()).not.toEqual(START);
    interrupt();
    fire("pointermove", 190, 160, FINGER);
    expect(stops()).toEqual(START);
    expect(litStops()).toBe(0);
  });

  it("are removed by a long press, and no other one moves in their place", () => {
    fire("pointerdown", 115, 112, FINGER);
    contextMenu(115, 112);
    expect(removed).toHaveBeenCalledExactlyOnceWith([
      { vehicleId: "v1", waypointIndex: 0 },
      { vehicleId: "v2", waypointIndex: 0 },
    ]);
    fire("pointermove", 160, 140, FINGER);
    expect(stops()).toEqual(START);
  });

  it("are removed by a right click, but not while they are dragged", () => {
    contextMenu(300, 100);
    expect(removed).toHaveBeenCalledExactlyOnceWith([{ vehicleId: "v1", waypointIndex: 1 }]);
    removed.mockClear();
    fire("pointerdown", 300, 100);
    fire("pointermove", 340, 100);
    contextMenu(340, 100);
    expect(removed).not.toHaveBeenCalled();
  });
});
