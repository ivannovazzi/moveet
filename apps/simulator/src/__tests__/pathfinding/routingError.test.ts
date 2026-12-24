import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { bundle } = vi.hoisted(() => ({ bundle: { path: "" } }));
vi.mock("../../modules/workerBundle", () => ({ workerBundlePath: () => bundle.path }));

import { RoadNetwork } from "../../modules/RoadNetwork";
import { FleetManager } from "../../modules/FleetManager";
import { SimulationController } from "../../modules/SimulationController";
import { VehicleManager } from "../../modules/VehicleManager";

const geojsonPath = path.join(__dirname, "..", "fixtures", "test-network.geojson");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worker-bundle-"));

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a simulator without a pathfinding worker bundle", () => {
  it("says so before the first search, after it, and no longer once the bundle is built", async () => {
    bundle.path = path.join(dir, "missing.cjs");
    const network = new RoadNetwork(geojsonPath);
    const vehicles = new VehicleManager(network, new FleetManager());
    const controller = new SimulationController(vehicles);
    const reason = () => controller.getStatus().routingError;
    expect(reason()).toMatch(/worker bundle not found .*npm run build:worker/);

    const [a, b] = [network.getRandomNode(), network.getRandomNode()];
    await expect(network.findRouteAsync(a, b)).rejects.toThrow("Pathfinding is unavailable");
    expect(reason()).toMatch(/worker bundle not found/);

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(bundle.path, "");
    expect(reason()).toBeUndefined();
  });
});
