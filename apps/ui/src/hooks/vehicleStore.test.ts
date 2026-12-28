import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { decodeVehicleFrame, encodeVehicleFrame, type VehicleFrame } from "@moveet/shared-types";
import type { VehicleDTO } from "@/types";
import { vehicleStore } from "./vehicleStore";
import { createVehicleDTO } from "@/test/mocks/types";

beforeEach(() => {
  vehicleStore.replace([]);
  vehicleStore.setTrailCapacity(60);
});

/** What the server would send for `vehicles`, handles counting from `first`. */
function frameOf(vehicles: VehicleDTO[], { epoch = 1, first = 0, define = true } = {}) {
  const definitions = vehicles.map((v, i) => ({
    handle: first + i,
    id: v.id,
    name: v.name,
    type: v.type,
    fleetId: v.fleetId,
  }));
  return decodeVehicleFrame(
    encodeVehicleFrame(
      epoch,
      vehicles,
      definitions.map((d) => d.handle),
      define ? definitions : []
    )
  ) as VehicleFrame;
}

describe("vehicleStore: a recording without names", () => {
  // What recordings made before names were kept carry.
  const recorded = (id: string, position: [number, number]) =>
    ({ id, position, speed: 20, heading: 90, edgeId: "" }) as unknown as VehicleDTO;

  it("keeps the name and type of a vehicle it knows, also for the live frames after it", () => {
    const live = createVehicleDTO({ id: "v1", name: "Truck 1", type: "truck", fleetId: "f1" });
    vehicleStore.applyFrame(frameOf([live]));
    vehicleStore.enqueue(recorded("v1", [2, 2]));
    expect(vehicleStore.get("v1")).toMatchObject({
      name: "Truck 1",
      type: "truck",
      position: [2, 2],
    });
    expect(vehicleStore.getAll().get("v1")).toMatchObject({ name: "Truck 1", type: "truck" });

    vehicleStore.applyFrame(frameOf([live], { define: false }));
    expect(vehicleStore.get("v1")).toMatchObject({ name: "Truck 1", type: "truck" });
  });

  it("shows a vehicle it does not know by its id, as a car", () => {
    vehicleStore.set(recorded("ghost", [2, 2]));
    const slot = vehicleStore.slotOf("ghost") as number;
    expect(vehicleStore.infoAt(slot)).toMatchObject({ id: "ghost", name: "ghost", type: "car" });
    expect(vehicleStore.get("ghost")).toMatchObject({ name: "ghost", type: "car" });
  });

  it("does not hand a freed slot's name to the next vehicle", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", name: "Truck 1", type: "truck" }));
    vehicleStore.remove("v1");
    vehicleStore.set(recorded("ghost", [2, 2]));
    expect(vehicleStore.get("ghost")).toMatchObject({ name: "ghost", type: "car" });
  });
});

describe("vehicleStore: binary frames", () => {
  it("applies a frame so that it reads like the same vehicles sent as JSON", () => {
    const vehicles = [
      createVehicleDTO({ id: "v1", position: [-1.29, 36.82], speed: 12.5, heading: 45 }),
      createVehicleDTO({
        id: "v2",
        fleetId: "f1",
        etaSeconds: 30,
        timestamp: 5,
        faults: { active: ["duplicate"] },
      }),
    ];
    vehicleStore.applyFrame(frameOf(vehicles));
    expect([...vehicleStore.getAll().values()]).toEqual(vehicles);
    expect(vehicleStore.get("v2")).toEqual(vehicles[1]);
  });

  it("updates vehicles by handle, without another definition", () => {
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "v1", position: [1, 1] })]));
    const before = vehicleStore.getVersion();
    vehicleStore.applyFrame(
      frameOf([createVehicleDTO({ id: "v1", position: [2, 2] })], { define: false })
    );
    expect(vehicleStore.getVersion()).toBeGreaterThan(before);
    expect(vehicleStore.get("v1")?.position).toEqual([2, 2]);
    expect(vehicleStore.getAll().get("v1")?.position).toEqual([2, 2]);
  });

  it("keeps a vehicle's altitude until it is told another, and not for the next vehicle", () => {
    const [a, b] = ["a", "b"].map((id) => createVehicleDTO({ id }));
    const altitudes = () => ["a", "b"].map((id) => vehicleStore.get(id)?.altitude);
    vehicleStore.applyFrame({
      ...frameOf([a, b]),
      altitudes: [0, 250, 1, 371],
    });
    expect(altitudes()).toEqual([250, 371]);
    vehicleStore.applyFrame({
      ...frameOf([a, b], { define: false }),
      altitudes: [1, null],
    });
    expect(altitudes()).toEqual([250, undefined]);
    expect(vehicleStore.getAll().get("a")?.altitude).toBe(250);

    vehicleStore.set({ ...b, altitude: 372.4 });
    expect(altitudes()).toEqual([250, 372.4]);
    vehicleStore.applyFrame(frameOf([a, b], { epoch: 2 }));
    expect(altitudes()).toEqual([undefined, undefined]);
  });

  it("keeps listing a vehicle outside the area, and does not draw it there", () => {
    const [near, far] = ["near", "far"].map((id) => createVehicleDTO({ id, position: [1, 1] }));
    vehicleStore.replace([near, far]);
    const moved = [
      { ...near, position: [1.001, 1] as [number, number] },
      { ...far, position: [2, 2] as [number, number], speed: 7 },
    ];
    vehicleStore.applyFrame({ ...frameOf(moved), outside: 1 });
    expect(vehicleStore.get("far")).toMatchObject({ position: [2, 2], speed: 7 });
    const isDrawn = (id: string) => vehicleStore.motion.locate(vehicleStore.slotOf(id) as number);
    expect([isDrawn("near"), isDrawn("far")]).toEqual([true, false]);

    // Nor when the whole fleet is read again.
    vehicleStore.replace([near, far]);
    vehicleStore.applyFrame(frameOf([far], { define: false, first: 1 }));
    expect(isDrawn("far")).toBe(true);
  });

  it("ignores handles nobody defined", () => {
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "v1" })], { epoch: 8, define: false }));
    expect(vehicleStore.size).toBe(0);
  });

  it("does not carry handles over to a new epoch", () => {
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "old" })], { epoch: 1 }));
    vehicleStore.applyFrame(
      frameOf([createVehicleDTO({ id: "new", position: [9, 9] })], { epoch: 2, define: false })
    );
    expect(vehicleStore.get("old")?.position).not.toEqual([9, 9]);
  });

  it("brings a vehicle back that was dropped locally but is still being sent", () => {
    const [a, b] = ["a", "b"].map((id) => createVehicleDTO({ id, position: [1, 1] }));
    vehicleStore.applyFrame(frameOf([a, b]));
    vehicleStore.replace([createVehicleDTO({ id: "c" })]); // may take over a freed slot
    vehicleStore.applyFrame(frameOf([a, b], { define: false }));
    expect([...vehicleStore.getAll().keys()].sort()).toEqual(["a", "b", "c"]);
    expect(vehicleStore.get("a")?.position).toEqual([1, 1]);
  });

  it("applies queued JSON updates first, so the frame wins", () => {
    vehicleStore.enqueue(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "v1", position: [2, 2] })]));
    expect(vehicleStore.get("v1")?.position).toEqual([2, 2]);
  });

  it("drops the fault sample of a vehicle that reports clean again", () => {
    const faulty = createVehicleDTO({ id: "v1", timestamp: 5, faults: { active: ["duplicate"] } });
    vehicleStore.applyFrame(frameOf([faulty]));
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "v1" })]));
    expect(vehicleStore.get("v1")?.faults).toBeUndefined();
  });
});

describe("vehicleStore: slots", () => {
  it("keeps a vehicle's slot across updates and replacements", () => {
    vehicleStore.replace(["a", "b"].map((id) => createVehicleDTO({ id })));
    const slot = vehicleStore.slotOf("b") as number;
    const generation = vehicleStore.generation[slot];
    vehicleStore.replace([createVehicleDTO({ id: "b", position: [3, 4] })]);
    expect(vehicleStore.slotOf("b")).toBe(slot);
    expect(vehicleStore.generation[slot]).toBe(generation);
    expect([vehicleStore.lat[slot], vehicleStore.lng[slot]]).toEqual([3, 4]);
  });

  it("marks a slot that was handed to another vehicle", () => {
    vehicleStore.replace([createVehicleDTO({ id: "a" })]);
    const slot = vehicleStore.slotOf("a") as number;
    const generation = vehicleStore.generation[slot];
    vehicleStore.replace([createVehicleDTO({ id: "b" })]);
    expect(vehicleStore.slotOf("b")).toBe(slot);
    expect(vehicleStore.generation[slot]).not.toBe(generation);
    expect(vehicleStore.infoAt(slot)?.id).toBe("b");
  });

  it("grows past its initial size without losing anyone", () => {
    const many = Array.from({ length: 1000 }, (_, i) =>
      createVehicleDTO({ id: `v${i}`, position: [i, -i] })
    );
    vehicleStore.replace(many);
    expect(vehicleStore.size).toBe(1000);
    expect(vehicleStore.get("v0")?.position).toEqual([0, -0]);
    expect(vehicleStore.get("v999")?.position).toEqual([999, -999]);
  });

  it("lays a new fleet out in order and gives up slots a smaller one does not need", () => {
    const fleet = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => createVehicleDTO({ id: `${prefix}${i}` }));
    vehicleStore.replace(fleet("a", 500));
    vehicleStore.replace(fleet("b", 3));
    expect(vehicleStore.slots).toBe(3);
    expect(["b0", "b1", "b2"].map((id) => vehicleStore.slotOf(id))).toEqual([0, 1, 2]);
    // The slots given up are free to use again.
    vehicleStore.replace([...fleet("b", 3), ...fleet("c", 400)]);
    expect(vehicleStore.slots).toBe(403);
    expect(vehicleStore.get("c399")?.id).toBe("c399");
  });

  it("keeps the order of the last replacement", () => {
    vehicleStore.replace(["a", "b", "c"].map((id) => createVehicleDTO({ id })));
    vehicleStore.replace(["c", "a"].map((id) => createVehicleDTO({ id })));
    expect([...vehicleStore.entries()].map(([id]) => id)).toEqual(["c", "a"]);
    expect([...vehicleStore.getAll().keys()]).toEqual(["c", "a"]);
  });
});

describe("vehicleStore: lanes", () => {
  const M = 1 / 111_320;

  it.each(["frame", "message"])("draws a vehicle in its lane, by %s, where it is", (how) => {
    const dto = createVehicleDTO({ id: "v1", position: [0, 0], laneOffset: [3, -6, 0] });
    if (how === "frame") vehicleStore.applyFrame(frameOf([dto]));
    else vehicleStore.set(dto);
    vehicleStore.motion.advance(performance.now());
    const [lat, lng] = vehicleStore.getDrawnPosition("v1") as [number, number];
    expect(lng / M).toBeCloseTo(3, 1);
    expect(lat / M).toBeCloseTo(-6, 1);
    // For everybody else it is on the middle of the road, as reported.
    expect(vehicleStore.get("v1")?.position).toEqual([0, 0]);
  });

  it("forgets the lane of a vehicle that no longer has one", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [0, 0], laneOffset: [3, -6, 0] }));
    const release = vehicleStore.retainTrails();
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [0, 0] }));
    const [before, after] = vehicleStore.getTrail("v1");
    release();
    expect(before[0]).toBeCloseTo(-6 * M, 9);
    expect(before[1]).toBeCloseTo(3 * M, 9);
    expect(after).toEqual([0, 0]);
  });
});

describe("vehicleStore: why a vehicle stands still", () => {
  it.each(["frame", "message"])("is known until the next update, by %s", (how) => {
    const send = (dto: ReturnType<typeof createVehicleDTO>) =>
      how === "frame" ? vehicleStore.applyFrame(frameOf([dto])) : vehicleStore.set(dto);
    const shown = createVehicleDTO({ id: "v1" });
    const read = () => {
      vehicleStore.read(vehicleStore.slotOf("v1") as number, shown);
      return shown.standing;
    };
    send(createVehicleDTO({ id: "v1", standing: "queue" }));
    expect(read()).toBe("queue");
    send(createVehicleDTO({ id: "v1" }));
    expect(read()).toBeUndefined();
  });
});

describe("vehicleStore: trails on demand", () => {
  it("records nothing until somebody wants trails", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));
    expect([...vehicleStore.getTrailIds()]).toEqual([]);
  });

  it("starts a trail where the vehicle is and follows both kinds of update", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    const release = vehicleStore.retainTrails();
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));
    vehicleStore.applyFrame(frameOf([createVehicleDTO({ id: "v1", position: [3, 3] })]));
    expect(vehicleStore.getTrail("v1")).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    release();
  });

  it("ends the drawn trail at the drawn vehicle, not at its last report", () => {
    const release = vehicleStore.retainTrails();
    const { motion } = vehicleStore;
    const started = performance.now();
    for (let i = 0; i <= 4; i++) {
      const times = { at: 10_000 + i * 500, from: 9_500 + i * 500 };
      const dto = createVehicleDTO({ id: "v1", position: [1 + i / 10_000, 1] });
      vehicleStore.applyFrame({ ...frameOf([dto]), times });
    }
    motion.advance(started);
    const drawn = vehicleStore.getDrawnPosition("v1");
    expect(drawn?.[0]).toBeLessThan(1.0004);
    const trail = vehicleStore.getDrawnTrail("v1");
    expect(trail[trail.length - 1]).toEqual(drawn);
    expect(trail.length).toBeLessThan(vehicleStore.getTrail("v1").length + 1);
    for (const [lat] of trail) expect(lat).toBeLessThanOrEqual(drawn?.[0] ?? 0);
    release();
  });

  it("knows which way a vehicle drives where it is drawn, before the corner it has turned", () => {
    const started = performance.now();
    for (let i = 0; i <= 4; i++) {
      const times = { at: 10_000 + i * 500, from: 9_500 + i * 500 };
      // North, and in the last step around the corner to the east.
      const position: [number, number] = i < 4 ? [1 + i / 1000, 1] : [1.003, 1.001];
      const dto = createVehicleDTO({ id: "v1", position, heading: i < 4 ? 0 : 90 });
      vehicleStore.applyFrame({ ...frameOf([dto]), times });
    }
    vehicleStore.motion.advance(started);
    expect(vehicleStore.get("v1")?.heading).toBe(90);
    expect(vehicleStore.getDrawnHeading("v1")).toBeCloseTo(0);
    expect(vehicleStore.getDrawnHeading("nobody")).toBeUndefined();
  });

  it("stops and forgets once the last user lets go", () => {
    const [first, second] = [vehicleStore.retainTrails(), vehicleStore.retainTrails()];
    vehicleStore.set(createVehicleDTO({ id: "v1" }));
    first();
    first(); // releasing twice must not let go for somebody else
    expect(vehicleStore.getTrail("v1")).toHaveLength(1);
    second();
    vehicleStore.set(createVehicleDTO({ id: "v1" }));
    expect([...vehicleStore.getTrailIds()]).toEqual([]);
  });
});

describe("vehicleStore — trail buffer", () => {
  // The buffer only fills while a consumer such as the breadcrumb layer is
  // mounted; hold it open the way that layer does.
  let release: () => void;
  beforeEach(() => {
    release = vehicleStore.retainTrails();
  });
  afterEach(() => release());

  it("getTrail returns empty array for unknown vehicle", () => {
    expect(vehicleStore.getTrail("nonexistent")).toEqual([]);
  });

  it("set() appends position to vehicle trail", () => {
    const dto = createVehicleDTO({ id: "v1", position: [-1.29, 36.82] });
    vehicleStore.set(dto);

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toEqual([[-1.29, 36.82]]);
  });

  it("set() maintains trail across multiple updates", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [-1.29, 36.82] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [-1.3, 36.83] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [-1.31, 36.84] }));

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toEqual([
      [-1.29, 36.82],
      [-1.3, 36.83],
      [-1.31, 36.84],
    ]);
  });

  it("trail respects capacity limit (drops oldest)", () => {
    // Set a small capacity to make the test manageable
    vehicleStore.setTrailCapacity(3);

    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [3, 3] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [4, 4] }));

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toHaveLength(3);
    // Oldest position [1,1] should have been dropped
    expect(trail).toEqual([
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
  });

  it("setTrailCapacity changes buffer size", () => {
    vehicleStore.setTrailCapacity(5);

    for (let i = 0; i < 10; i++) {
      vehicleStore.set(createVehicleDTO({ id: "v1", position: [i, i] }));
    }

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toHaveLength(5);
    expect(trail[0]).toEqual([5, 5]);
    expect(trail[4]).toEqual([9, 9]);
  });

  it("setTrailCapacity trims existing trails when reduced", () => {
    // Start with default capacity, add several positions
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [3, 3] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [4, 4] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [5, 5] }));

    expect(vehicleStore.getTrail("v1")).toHaveLength(5);

    // Reduce capacity to 2 — should trim from front (oldest)
    vehicleStore.setTrailCapacity(2);

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toHaveLength(2);
    expect(trail).toEqual([
      [4, 4],
      [5, 5],
    ]);
  });

  it("replace() clears all trails", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v2", position: [2, 2] }));

    expect(vehicleStore.getTrail("v1")).toHaveLength(1);
    expect(vehicleStore.getTrail("v2")).toHaveLength(1);

    vehicleStore.replace([createVehicleDTO({ id: "v1", position: [3, 3] })]);

    expect(vehicleStore.getTrail("v1")).toEqual([]);
    expect(vehicleStore.getTrail("v2")).toEqual([]);
  });

  it("clearTrails() clears trails without affecting vehicles", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));

    expect(vehicleStore.getTrail("v1")).toHaveLength(2);
    expect(vehicleStore.getAll().has("v1")).toBe(true);

    vehicleStore.clearTrails();

    // Trails are gone
    expect(vehicleStore.getTrail("v1")).toEqual([]);
    // But the vehicle is still in the store
    expect(vehicleStore.getAll().has("v1")).toBe(true);
    expect(vehicleStore.getAll().get("v1")!.id).toBe("v1");
  });

  it("remove() deletes both the vehicle and its trail data", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [2, 2] }));

    expect(vehicleStore.getAll().has("v1")).toBe(true);
    expect(vehicleStore.getTrail("v1")).toHaveLength(2);

    vehicleStore.remove("v1");

    expect(vehicleStore.getAll().has("v1")).toBe(false);
    expect(vehicleStore.getTrail("v1")).toEqual([]);
    // Internal trails map should no longer even have an entry for v1 (not just empty).
    expect([...vehicleStore.getTrailIds()]).not.toContain("v1");
  });

  it("remove() does not affect other vehicles' trails (spawn/despawn cycle)", () => {
    vehicleStore.set(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.set(createVehicleDTO({ id: "v2", position: [9, 9] }));
    vehicleStore.set(createVehicleDTO({ id: "v2", position: [10, 10] }));

    vehicleStore.remove("v1");

    expect(vehicleStore.getAll().has("v1")).toBe(false);
    expect([...vehicleStore.getTrailIds()]).not.toContain("v1");
    expect(vehicleStore.getAll().has("v2")).toBe(true);
    expect(vehicleStore.getTrail("v2")).toHaveLength(2);
  });

  it("repeated spawn/despawn cycles leave no residual trail entries", () => {
    for (let i = 0; i < 20; i++) {
      const id = `transient-${i}`;
      vehicleStore.set(createVehicleDTO({ id, position: [i, i] }));
      vehicleStore.set(createVehicleDTO({ id, position: [i + 1, i + 1] }));
      vehicleStore.remove(id);
    }

    expect([...vehicleStore.getTrailIds()]).toEqual([]);
    expect(vehicleStore.getAll().size).toBe(0);
  });

  it("enqueued updates are applied atomically before a read", () => {
    vehicleStore.enqueue(createVehicleDTO({ id: "v1", position: [1, 1] }));
    vehicleStore.enqueue(createVehicleDTO({ id: "v2", position: [2, 2] }));

    // Any read flushes the whole queue in one synchronous pass.
    const all = vehicleStore.getAll();
    expect(all.has("v1")).toBe(true);
    expect(all.has("v2")).toBe(true);
    expect(vehicleStore.getTrail("v1")).toEqual([[1, 1]]);
  });

  it("enqueue bumps the version once flushed", () => {
    const before = vehicleStore.getVersion();
    vehicleStore.enqueue(createVehicleDTO({ id: "v1", position: [1, 1] }));
    expect(vehicleStore.getVersion()).toBeGreaterThan(before);
  });

  it("replace() drops queued updates so stale data cannot resurface", () => {
    vehicleStore.enqueue(createVehicleDTO({ id: "stale", position: [1, 1] }));
    vehicleStore.replace([createVehicleDTO({ id: "fresh", position: [2, 2] })]);

    const all = vehicleStore.getAll();
    expect(all.has("stale")).toBe(false);
    expect(all.has("fresh")).toBe(true);
  });

  it("default trail capacity is 60", () => {
    // Fill more than 60 positions for a vehicle
    for (let i = 0; i < 70; i++) {
      vehicleStore.set(createVehicleDTO({ id: "v1", position: [i, i] }));
    }

    const trail = vehicleStore.getTrail("v1");
    expect(trail).toHaveLength(60);
    // The first 10 positions (0-9) should have been dropped
    expect(trail[0]).toEqual([10, 10]);
    expect(trail[59]).toEqual([69, 69]);
  });
});
