/// <reference lib="webworker" />
import { NamePlacer, type GeoBox, type NamedRoads } from "./placement";

export type PlacementRequest =
  | { type: "roads"; roads: NamedRoads }
  | { type: "names"; id: number; box: GeoBox; zoom: number };

let placer: NamePlacer | null = null;

self.onmessage = ({ data }: MessageEvent<PlacementRequest>) => {
  if (data.type === "roads") {
    placer = new NamePlacer(data.roads);
    return;
  }
  self.postMessage({ id: data.id, names: placer?.within(data.box, data.zoom) ?? [] });
};
