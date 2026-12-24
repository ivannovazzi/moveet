import { describe, it, expect } from "vitest";
import type { RoadNetwork } from "@/types";
import {
  computeFeatureBounds,
  cullRoadFeatures,
  minorRoadZoom,
  LOD_MIN_ZOOM_FOR_MINOR_ROADS,
  type ViewportBox,
} from "./roadCulling";

type RoadFeature = RoadNetwork["features"][number];

function feature(
  id: string,
  coords: [number, number][],
  highway: string,
  type = "road"
): RoadFeature {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: coords },
    properties: { name: id, type, highway },
  };
}

// A 1x1 degree viewport centred on the origin.
const VIEWPORT: ViewportBox = [
  [0, 0],
  [1, 1],
];

// Features at known positions relative to VIEWPORT.
const inside = feature(
  "inside",
  [
    [0.4, 0.4],
    [0.6, 0.6],
  ],
  "primary"
);
const insideMinor = feature(
  "insideMinor",
  [
    [0.4, 0.4],
    [0.6, 0.6],
  ],
  "residential"
);
// Across the right edge, with one end outside.
const across = feature(
  "across",
  [
    [0.9, 0.5],
    [1.2, 0.5],
  ],
  "primary"
);
const farOutside = feature(
  "farOutside",
  [
    [5, 5],
    [6, 6],
  ],
  "primary"
);
const farOutsideMinor = feature(
  "farOutsideMinor",
  [
    [5, 5],
    [6, 6],
  ],
  "residential"
);

const ALL = [inside, insideMinor, across, farOutside, farOutsideMinor];
const BOUNDS = computeFeatureBounds(ALL);

function ids(features: readonly RoadFeature[]): string[] {
  return features.map((f) => f.properties.name as string).sort();
}

describe("computeFeatureBounds", () => {
  it("computes index-aligned [minLng,minLat,maxLng,maxLat] per feature", () => {
    const bounds = computeFeatureBounds([
      feature(
        "a",
        [
          [2, 3],
          [-1, 8],
          [4, 0],
        ],
        "primary"
      ),
    ]);
    expect(bounds[0]).toEqual([-1, 0, 4, 8]);
  });

  it("returns an array index-aligned with the input", () => {
    expect(BOUNDS).toHaveLength(ALL.length);
  });
});

describe("minorRoadZoom", () => {
  it("keeps every road of a small network at every zoom the camera reaches", () => {
    // The bundled demo map fits at about 14 and can be zoomed out one level.
    expect(minorRoadZoom(13.98)).toBeLessThanOrEqual(12.98);
    expect(minorRoadZoom(12.4)).toBeLessThanOrEqual(11.4);
  });

  it("drops the minor roads of a large network until some way in from the fitted view", () => {
    // A metropolitan network fits at about 10.4 and has tens of thousands of them.
    expect(minorRoadZoom(10.4)).toBeGreaterThan(11.4);
    expect(minorRoadZoom(10.4)).toBeLessThanOrEqual(LOD_MIN_ZOOM_FOR_MINOR_ROADS);
  });

  it("never asks for more than the fixed threshold, and falls back to it", () => {
    expect(minorRoadZoom(17)).toBe(LOD_MIN_ZOOM_FOR_MINOR_ROADS);
    expect(minorRoadZoom(11.9)).toBe(LOD_MIN_ZOOM_FOR_MINOR_ROADS);
    expect(minorRoadZoom(null)).toBe(LOD_MIN_ZOOM_FOR_MINOR_ROADS);
  });
});

describe("cullRoadFeatures", () => {
  it("keeps every road that touches the view, whatever its class", () => {
    expect(ids(cullRoadFeatures(ALL, BOUNDS, VIEWPORT))).toEqual([
      "across",
      "inside",
      "insideMinor",
    ]);
  });

  it("hands back the same array when nothing is culled, so nothing is uploaded again", () => {
    const wide: ViewportBox = [
      [-10, -10],
      [10, 10],
    ];
    expect(cullRoadFeatures(ALL, BOUNDS, wide)).toBe(ALL);
  });

  it("keeps everything for a view without extent, before the first layout", () => {
    const degenerate: ViewportBox = [
      [0, 0],
      [0, 0],
    ];
    expect(cullRoadFeatures(ALL, BOUNDS, degenerate)).toBe(ALL);
  });
});
