import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClientDeps } from "./types";
import { ConditionSegment } from "./conditions";

function makeDeps() {
  const http = {
    get: vi.fn().mockResolvedValue({ data: undefined }),
    post: vi.fn().mockResolvedValue({ data: undefined }),
    put: vi.fn().mockResolvedValue({ data: undefined }),
    delete: vi.fn().mockResolvedValue({ data: undefined }),
  };
  const ws = { on: vi.fn(), off: vi.fn() };
  return { deps: { http, ws } as unknown as ClientDeps, http, ws };
}

describe("ConditionSegment", () => {
  let h: ReturnType<typeof makeDeps>;
  let seg: ConditionSegment;
  beforeEach(() => {
    h = makeDeps();
    seg = new ConditionSegment(h.deps);
  });

  it("reads, creates, ends and clears conditions", async () => {
    const spec = { target: { vehicleIds: ["7"] }, park: {} };
    await seg.getConditions();
    await seg.createCondition(spec);
    await seg.removeCondition("v7 parked");
    await seg.clearConditions();
    expect(h.http.get).toHaveBeenCalledWith("/conditions");
    expect(h.http.post).toHaveBeenCalledWith("/conditions", spec);
    // Ids are caller-chosen strings: encoded, never spliced raw into the path.
    expect(h.http.delete).toHaveBeenCalledWith("/conditions/v7%20parked");
    expect(h.http.delete).toHaveBeenCalledWith("/conditions");
  });

  it("reads and replaces the start-point list in its envelope", async () => {
    const points = [{ all: true, position: [-1.29, 36.82] as [number, number] }];
    await seg.getStartPoints();
    await seg.setStartPoints(points);
    expect(h.http.get).toHaveBeenCalledWith("/start-points");
    expect(h.http.put).toHaveBeenCalledWith("/start-points", { startPoints: points });
  });

  it("relocates a vehicle by id with a [lat, lng] position", async () => {
    await seg.relocateVehicle("veh/1", { position: [-1.3, 36.8] });
    expect(h.http.post).toHaveBeenCalledWith("/vehicles/veh%2F1/relocate", {
      position: [-1.3, 36.8],
    });
  });

  it("passes the status of a refused relocation through", async () => {
    h.http.post.mockResolvedValueOnce({ data: undefined, error: "on a job", status: 409 });
    const res = await seg.relocateVehicle("5", { position: [0, 0] });
    expect(res).toEqual({ data: undefined, error: "on a job", status: 409 });
  });

  it("subscribes to the conditions channel", () => {
    const fn = vi.fn();
    seg.onConditions(fn);
    seg.offConditions(fn);
    expect(h.ws.on).toHaveBeenCalledWith("conditions", fn);
    expect(h.ws.off).toHaveBeenCalledWith("conditions", fn);
  });

  it("keeps its methods bound for destructuring", async () => {
    const { getConditions } = seg;
    await getConditions();
    expect(h.http.get).toHaveBeenCalledWith("/conditions");
  });
});
