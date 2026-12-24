import type { ApiResponse } from "@/types";
import { config } from "@/utils/config";
import { HttpClient } from "@/utils/httpClient";

/**
 * The ground of the active map (`GET /land`, written by `apps/network`'s
 * `land` command): a GeoJSON collection whose features have a `kind` and are in
 * the order to draw them.
 */

export interface LandArea {
  kind: "built" | "park" | "wood" | "water" | "paved";
  rings: [number, number][][];
}

export interface LandLine {
  kind: "stream" | "river" | "taxiway" | "runway";
  path: [number, number][];
}

export interface Land {
  areas: LandArea[];
  lines: LandLine[];
}

interface LandFeature {
  properties: { kind: string };
  geometry:
    | { type: "Polygon"; coordinates: LandArea["rings"] }
    | { type: "LineString"; coordinates: LandLine["path"] };
}

/** What a map without ground data has. */
export const NO_LAND: Land = { areas: [], lines: [] };

const AREAS = new Set(["built", "park", "wood", "water", "paved"]);
const LINES = new Set(["stream", "river", "taxiway", "runway"]);

/** Sorts the features by shape. A kind this version does not know is left out. */
export function readLand(features: readonly LandFeature[]): Land {
  const land: Land = { areas: [], lines: [] };
  for (const { properties, geometry } of features) {
    const { kind } = properties;
    if (geometry.type === "Polygon" && AREAS.has(kind)) {
      land.areas.push({ kind: kind as LandArea["kind"], rings: geometry.coordinates });
    } else if (geometry.type === "LineString" && LINES.has(kind)) {
      land.lines.push({ kind: kind as LandLine["kind"], path: geometry.coordinates });
    }
  }
  return land;
}

type Get = <T>(path: string) => Promise<ApiResponse<T>>;

const client = new HttpClient(config.apiUrl);

/** The active map's ground, or none when it has none or cannot be reached. */
export async function loadLand(get: Get = (path) => client.get(path)): Promise<Land> {
  const { data } = await get<{ features?: LandFeature[] }>("/land");
  return data?.features?.length ? readLand(data.features) : NO_LAND;
}
