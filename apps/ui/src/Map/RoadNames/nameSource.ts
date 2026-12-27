import type { RoadNetwork } from "@/types";
import { roadRank } from "@/components/Map/components/roadStyle";
import { textWidth } from "./letters";
import { NamePlacer, type GeoBox, type NamedRoads, type PlacedName } from "./placement";
import type { PlacementRequest } from "./placement.worker";

export interface NameSource {
  /** The names in `box` that show at `zoom` or before. */
  within(box: GeoBox, zoom: number): Promise<PlacedName[]>;
  close(): void;
}

/** Where traffic lights are drawn, as `[lng, lat]`. */
export interface SignalSpots {
  /** One per approach, close up. */
  lights: [number, number][];
  /** One per signal, from further out. */
  markers: [number, number][];
}

/** Finds the spots in a worker; where there are none, here. */
export function createNameSource(network: RoadNetwork, signals: SignalSpots): NameSource {
  const roads = packRoads(network, signals);
  if (typeof Worker === "undefined") {
    const placer = new NamePlacer(roads);
    return { within: async (box, zoom) => placer.within(box, zoom), close: () => {} };
  }

  const worker = new Worker(new URL("./placement.worker.ts", import.meta.url), { type: "module" });
  const send = (message: PlacementRequest, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);
  const waiting = new Map<number, (names: PlacedName[]) => void>();
  let last = 0;
  worker.onmessage = ({ data }: MessageEvent<{ id: number; names: PlacedName[] }>) => {
    waiting.get(data.id)?.(data.names);
    waiting.delete(data.id);
  };
  const { widths, nameOf, ranks, starts, points } = roads;
  send({ type: "roads", roads }, [
    widths.buffer,
    nameOf.buffer,
    ranks.buffer,
    starts.buffer,
    points.buffer,
  ]);
  return {
    within: (box, zoom) =>
      new Promise((resolve) => {
        last += 1;
        waiting.set(last, resolve);
        send({ type: "names", id: last, box, zoom });
      }),
    close: () => worker.terminate(),
  };
}

export function packRoads(
  { features }: RoadNetwork,
  { lights = [], markers = [] }: Partial<SignalSpots> = {}
): NamedRoads {
  const named = features.filter(
    ({ properties, geometry }) => properties.name && geometry.coordinates.length > 1
  );
  const indices = new Map<string, number>();
  const nameOf = new Uint32Array(named.length);
  const ranks = new Float32Array(named.length);
  const starts = new Uint32Array(named.length + 1);
  named.forEach(({ properties, geometry }, i) => {
    const name = properties.name as string;
    let index = indices.get(name);
    if (index === undefined) {
      index = indices.size;
      indices.set(name, index);
    }
    nameOf[i] = index;
    ranks[i] = roadRank(properties);
    starts[i + 1] = starts[i] + geometry.coordinates.length;
  });
  const points = new Float64Array(2 * starts[named.length]);
  let at = 0;
  for (const { geometry } of named) {
    for (const [lng, lat] of geometry.coordinates) {
      points[at++] = lng;
      points[at++] = lat;
    }
  }
  const names = [...indices.keys()];
  return {
    names,
    widths: Float32Array.from(names, textWidth),
    nameOf,
    ranks,
    starts,
    points,
    obstacles: Float64Array.from(lights.flat()),
    markers: Float64Array.from(markers.flat()),
  };
}
