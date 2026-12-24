import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { describe, expect, it, vi } from "vitest";
import type { GameLoop } from "../modules/GameLoop";
import { GeoFenceManager } from "../modules/GeoFenceManager";
import { GeoFenceWatch } from "../modules/GeoFenceWatch";
import { TrafficWorld } from "./fixtures/trafficWorld";

const DEG = 1 / 111_195;

/** A zone across the road, from `x` metres on, `length` metres long. */
function zone(id: string, x: number, length: number): GeoFence {
  const [west, east, north] = [x * DEG, (x + length) * DEG, 50 * DEG];
  return {
    id,
    name: id,
    type: "monitoring",
    polygon: [
      [west, -north],
      [east, -north],
      [east, north],
      [west, north],
    ],
    active: true,
  };
}

/** A straight road of 3 km and a way back, without anybody else on it. */
function drive(...zones: GeoFence[]) {
  const world = new TrafficWorld(
    { at: { a: [0, 0], b: [3000, 0], c: [3000, 500] }, ways: [[["a", "b", "c"]]] },
    { config: { trafficModel: "simple" } }
  );
  const fences = new GeoFenceManager(() => world.vehicles.clock.timeline());
  new GeoFenceWatch(world.vehicles, fences);
  const events: GeoFenceEvent[] = [];
  fences.on("geofence:event", (event) => events.push(event));
  for (const each of zones) fences.addZone(each);
  return { world, fences, events };
}

const seconds = (event: GeoFenceEvent) => Date.parse(event.timestamp) / 1000;
const told = (events: GeoFenceEvent[]) => events.map((e) => `${e.fenceId} ${e.event}`);

describe("GeoFenceWatch", () => {
  // At 360x the live loop reports a vehicle every 180 simulated seconds.
  it.each([1, 60, 360])("sees every crossing of a run at %ix, each at its own time", (speed) => {
    const zones = [300, 900, 1500, 2100].map((x) => zone(`z${x}`, x, 40));
    const { world, events } = drive(...zones);
    world.add("v", ["a", "b", "c"]);
    world.vehicles.clock.setSpeedMultiplier(speed);
    const { gameLoop } = world.vehicles as unknown as { gameLoop: GameLoop };
    gameLoop.getActiveVehicles().add("v");
    while (world.vehicles.clock.timeline() < 400_000) gameLoop.gameLoopTick();

    expect(told(events)).toEqual(zones.flatMap(({ id }) => [`${id} enter`, `${id} exit`]));
    const times = events.map(seconds);
    // 40 m at town speed, not the length of a tick.
    for (let i = 0; i < times.length; i += 2) {
      expect(times[i + 1] - times[i]).toBeGreaterThan(1);
      expect(times[i + 1] - times[i]).toBeLessThan(10);
    }
    expect(new Set(times).size).toBe(times.length);
  });

  it("sees a zone at a corner that the step started before and ended after", () => {
    const corner = zone("corner", 2998, 4);
    corner.polygon = corner.polygon.map(([lng, lat]) => [lng, lat / 25]);
    const { world, events } = drive(corner);
    const vehicle = world.add("v", ["a", "b", "c"], 2990);
    vehicle.speed = 50;
    world.run(10);
    expect(told(events)).toEqual(["corner enter", "corner exit"]);
  });

  it("tells of a vehicle standing in a zone that is drawn around it, once", () => {
    const { world, fences, events } = drive(zone("far", 2000, 40));
    const vehicle = world.add("v", ["a", "b", "c"], 100);
    vehicle.dwellUntil = Number.POSITIVE_INFINITY;
    world.run(3);
    expect(events).toEqual([]);

    fences.addZone(zone("here", 80, 40));
    world.run(3);
    expect(told(events)).toEqual(["here enter"]);
    expect(seconds(events[0])).toBeCloseTo(3, 3);
  });

  it("does not take a relocation for a drive through what lies in between", () => {
    const { world, events } = drive(zone("between", 1000, 40), zone("there", 1980, 100));
    world.add("v", ["a", "b", "c"], 100);
    world.run(2);
    world.put("v", ["a", "b", "c"], 2000);
    world.run(1);
    expect(told(events)).toEqual(["there enter"]);
  });

  it("goes by what a faulty device reports, not by where the vehicle is", () => {
    const { world, events } = drive(zone("z", 300, 40));
    world.add("v", ["a", "b", "c"], 280);
    vi.spyOn(world.vehicles.faults, "isActive").mockReturnValue(true);
    vi.spyOn(world.vehicles.faults, "hasProfile").mockReturnValue(true);
    world.run(30);
    expect(events).toEqual([]);

    const report = { id: "v", name: "v", type: "car", speed: 0, heading: 0 } as const;
    world.vehicles.emit("update", { ...report, position: [0, 320 * DEG], timestamp: 5 });
    expect(told(events)).toEqual(["z enter"]);
    // The device's clock may be wrong; the event is on the simulation's.
    expect(seconds(events[0])).toBeCloseTo(30, 3);
  });
});
