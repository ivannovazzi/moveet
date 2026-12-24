import { describe, expect, it } from "vitest";
import type { JobDTO, PlannedStop } from "@moveet/shared-types";
import { cheapestInsertion, type InsertionCandidate } from "../modules/dispatch/insertion";
import { firstOverload } from "../modules/dispatch/plan";

const NOW = 1_700_000_000_000;

function job(id: string, from: [number, number], to: [number, number], over = {}): JobDTO {
  return {
    id,
    reference: id,
    status: "pending",
    pickup: { position: from, serviceSeconds: 0 },
    dropoff: { position: to, serviceSeconds: 0 },
    strategy: "insertion",
    createdAt: NOW,
    slaSeconds: 36_000,
    slaDeadline: NOW + 36_000_000,
    slaBreached: false,
    ...over,
  };
}

function candidate(vehicleId: string, position: [number, number], over = {}): InsertionCandidate {
  return {
    vehicleId,
    position,
    freeAt: NOW,
    cruiseKmh: 40,
    detour: 1.3,
    capacity: 4,
    stops: [],
    ...over,
  };
}

function place(target: JobDTO, candidates: InsertionCandidate[], known: JobDTO[] = []) {
  return cheapestInsertion(target, candidates, (id) => known.find((j) => j.id === id), NOW);
}

const text = (stops?: PlannedStop[]) => stops?.map((s) => `${s.kind[0]}${s.jobId}`).join(" ");
const stop = (label: string): PlannedStop => ({
  jobId: label.slice(1),
  kind: label[0] === "p" ? "pickup" : "dropoff",
});
const plan = (labels: string) => labels.split(" ").map(stop);

describe("firstOverload", () => {
  const demand = (id: string) => ({ a: 2, b: 2, big: 5 })[id] ?? 1;

  it("counts what is already on board from the first stop", () => {
    expect(firstOverload(plan("pb da db"), demand, 3)).toBe(0);
    expect(firstOverload(plan("da pb db"), demand, 3)).toBe(-1);
  });

  it("finds the pickup that does not fit", () => {
    expect(firstOverload(plan("pa pb da db"), demand, 3)).toBe(1);
    expect(firstOverload(plan("pa pb da db"), demand, 4)).toBe(-1);
    expect(firstOverload(plan("pbig dbig"), demand, 4)).toBe(0);
  });
});

describe("cheapest insertion", () => {
  it("gives a job to the closest idle vehicle", () => {
    const found = place(job("a", [0, 0.01], [0, 0.02]), [
      candidate("far", [0, 0.2]),
      candidate("near", [0, 0]),
    ]);
    expect(found?.vehicleId).toBe("near");
    expect(text(found?.stops)).toBe("pa da");
  });

  it("picks up on the way when two jobs share a road", () => {
    const a = job("a", [0, 0.01], [0, 0.05]);
    const found = place(
      job("b", [0, 0.02], [0, 0.06]),
      [candidate("v", [0, 0], { stops: plan("pa da") })],
      [a]
    );
    expect(text(found?.stops)).toBe("pa pb da db");
  });

  it("does not carry both at once when they do not fit together", () => {
    const a = job("a", [0, 0.01], [0, 0.05], { demand: 3 });
    const found = place(
      job("b", [0, 0.02], [0, 0.06], { demand: 2 }),
      [candidate("v", [0, 0], { stops: plan("pa da") })],
      [a]
    );
    expect(text(found?.stops)).toBe("pa da pb db");
  });

  it("finds nobody for a job larger than every vehicle", () => {
    expect(place(job("a", [0, 0], [0, 1], { demand: 5 }), [candidate("v", [0, 0])])).toBeNull();
  });

  it("serves a tight window first", () => {
    const a = job("a", [0, 0.01], [0, 0.05]);
    const b = job("b", [0, 0.02], [0, 0.06]);
    b.dropoff.window = { end: NOW + 60_000 };
    const relaxed = candidate("v", [0, 0.02], { stops: plan("pa da") });
    expect(text(place(b, [relaxed], [a])?.stops)).toMatch(/^pb db/);
  });

  it("allows for roads that are longer than they look", () => {
    // By way of a it is 200 s to b on straight roads, and twice that on winding ones.
    const a = job("a", [0, -0.0045], [0, -0.005]);
    const b = job("b", [0, 0.01], [0, 0.011]);
    b.pickup.window = { end: NOW + 300_000 };
    const order = (detour: number) =>
      text(place(b, [candidate("v", [0, 0], { stops: plan("pa da"), detour })], [a])?.stops);
    expect(order(1)).toBe("pa da pb db");
    expect(order(2)).toBe("pb db pa da");
  });

  it("uses an idle vehicle rather than queueing behind a loaded one", () => {
    const a = job("a", [0, 0.01], [0, 0.2]);
    const found = place(
      job("b", [0, 0.2], [0, 0.21]),
      [candidate("busy", [0, 0], { stops: plan("pa da") }), candidate("idle", [0, 0.15])],
      [a]
    );
    expect(found?.vehicleId).toBe("idle");
  });

  it("counts the time a vehicle is still held at a stop", () => {
    const held = candidate("held", [0, 0], { freeAt: NOW + 3_600_000 });
    const found = place(job("a", [0, 0.01], [0, 0.02]), [held, candidate("free", [0, 0.03])]);
    expect(found?.vehicleId).toBe("free");
  });

  it("breaks a tie by roster order and stops at ten jobs", () => {
    const target = job("a", [0, 0.01], [0, 0.02]);
    const twins = [candidate("one", [0, 0]), candidate("two", [0, 0])];
    expect(place(target, twins)?.vehicleId).toBe("one");

    const others = Array.from({ length: 10 }, (_, i) => job(`${i}`, [0, 0.01], [0, 0.02]));
    const stops = others.flatMap((o) => plan(`p${o.id} d${o.id}`));
    expect(place(target, [candidate("full", [0, 0], { stops })], others)).toBeNull();
  });
});
