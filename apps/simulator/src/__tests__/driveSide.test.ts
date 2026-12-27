import fs from "fs";
import { describe, expect, it } from "vitest";
import { driveSideAt } from "../modules/roadnetwork/driveSide";
import { RoadNetwork } from "../modules/RoadNetwork";
import { writeMap } from "./fixtures/trafficWorld";
import type { Position } from "../types";

const LEFT: Record<string, Position> = {
  London: [51.507, -0.128],
  Belfast: [54.597, -5.93],
  Dublin: [53.35, -6.26],
  Dover: [51.127, 1.313],
  Nicosia: [35.167, 33.36],
  Valletta: [35.899, 14.514],
  Mumbai: [19.076, 72.878],
  Kathmandu: [27.717, 85.324],
  Bangkok: [13.756, 100.502],
  Singapore: [1.352, 103.82],
  Jakarta: [-6.208, 106.846],
  "Hong Kong": [22.319, 114.169],
  Tokyo: [35.676, 139.65],
  Sydney: [-33.869, 151.209],
  Auckland: [-36.848, 174.763],
  Suva: [-18.142, 178.442],
  Nairobi: [-1.286, 36.817],
  Kampala: [0.348, 32.583],
  Maputo: [-25.969, 32.573],
  "Cape Town": [-33.925, 18.424],
  Mauritius: [-20.16, 57.5],
  Kingston: [18.018, -76.81],
  Georgetown: [6.801, -58.155],
};

const RIGHT: Record<string, Position> = {
  Calais: [50.951, 1.858],
  Gibraltar: [36.14, -5.353],
  Reykjavik: [64.147, -21.943],
  Tromso: [69.649, 18.956],
  "New York": [40.713, -74.006],
  "San Juan": [18.466, -66.106],
  "Buenos Aires": [-34.604, -58.382],
  Shenzhen: [22.62, 114.06],
  Taipei: [25.033, 121.565],
  Seoul: [37.567, 126.978],
  Yangon: [16.867, 96.195],
  "Ho Chi Minh City": [10.823, 106.63],
  Vladivostok: [43.116, 131.886],
  "Addis Ababa": [9.03, 38.74],
  Kigali: [-1.944, 30.062],
  Kinshasa: [-4.441, 15.266],
  Longyearbyen: [78.223, 15.647],
  Ushuaia: [-54.802, -68.303],
};

describe("the driving side of a map", () => {
  it.each(Object.entries(LEFT))("is the left in %s", (_name, place) => {
    expect(driveSideAt(place)).toBe("left");
  });

  it.each(Object.entries(RIGHT))("is the right in %s", (_name, place) => {
    expect(driveSideAt(place)).toBe("right");
  });

  /** A crossroads around a place. */
  function mapAround([lat, lng]: Position): string {
    const file = writeMap({
      at: { a: [0, 0], b: [300, 0], c: [300, 300] },
      ways: [[["a", "b", "c"]]],
    });
    const map = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const { geometry } of map.features) {
      geometry.coordinates = geometry.coordinates.map(([x, y]: Position) => [x + lng, y + lat]);
    }
    fs.writeFileSync(file, JSON.stringify(map));
    return file;
  }

  it("follows from where its roads are, unless it is set", () => {
    const london = mapAround(LEFT.London);
    expect(new RoadNetwork(london).driveSide).toBe("left");
    expect(new RoadNetwork(london, { driveSide: "right" }).driveSide).toBe("right");
    expect(new RoadNetwork(mapAround(RIGHT.Calais)).driveSide).toBe("right");
  });

  it("is the same for a network that is loaded in the background", async () => {
    const network = await RoadNetwork.loadOffThread(mapAround(LEFT.Tokyo));
    expect(network.driveSide).toBe("left");
  });

  it("goes with the map when another one is swapped in, and back", () => {
    const network = new RoadNetwork(mapAround(LEFT.Nairobi));
    const incoming = new RoadNetwork(mapAround(RIGHT.Calais));
    network.swapGraphWith(incoming);
    expect(network.driveSide).toBe("right");
    network.swapGraphWith(incoming);
    expect(network.driveSide).toBe("left");
  });
});
