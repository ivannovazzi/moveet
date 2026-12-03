import type { Position } from "../../types";

/** Margin around the network's bounding box, in degrees of latitude (~10 km). */
const MARGIN_DEG = 0.1;

/** The part of the road network a bounds check needs. */
export interface BoundedNetwork {
  getBoundingBox(): { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

/**
 * True when `position` lies outside the road network's bounding box plus a
 * ~10 km margin, the same tolerance `POST /direction` applies. Shared by every
 * way a position enters the map (`START_POINTS`, `PUT /start-points`,
 * `POST /vehicles/:id/relocate` and the `relocate_vehicle` scenario action),
 * so they all accept and reject the same positions.
 */
export function outsideNetwork(network: BoundedNetwork, [lat, lon]: Position): boolean {
  const bbox = network.getBoundingBox();
  const midLatRad = (((bbox.minLat + bbox.maxLat) / 2) * Math.PI) / 180;
  const lonMargin = MARGIN_DEG / Math.max(Math.cos(midLatRad), 0.01);
  return (
    lat < bbox.minLat - MARGIN_DEG ||
    lat > bbox.maxLat + MARGIN_DEG ||
    lon < bbox.minLon - lonMargin ||
    lon > bbox.maxLon + lonMargin
  );
}

/** Thrown when a vehicle would be placed outside the road network bounds. */
export class OutsideNetworkError extends Error {
  constructor(message = "position: outside the road network bounds") {
    super(message);
    this.name = "OutsideNetworkError";
  }
}
