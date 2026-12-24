/**
 * How far the vehicle sprites pile up on screen.
 *
 * Neither the fleet size nor the zoom says that on its own: 5,000 vehicles are
 * legible across a metropolis and a solid smear over one district, and the zoom
 * that shows "the whole city" is different for every network. So the screen is
 * divided into spots the size of one sprite, and the measure is how many
 * vehicles share an occupied spot. At 1 every vehicle can be told apart.
 */
import { carPxForZoom, metersPerPixelAt } from "./vehicleAppearance";

/** The vehicle store, as far as this reads it. */
export interface CrowdingSource {
  slots: number;
  lat: ArrayLike<number>;
  lng: ArrayLike<number>;
  infoAt: (slot: number) => unknown;
}

export interface Crowding {
  /** Vehicles on screen. */
  vehicles: number;
  /** Mean number of them on a spot that has any. 0 for an empty view. */
  perSpot: number;
}

interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** A car with the room around it that keeps it apart from the next one. */
const SPOT_CAR_LENGTHS = 1.3;

/** deck.gl's world is 512 pixels wide at zoom 0. */
const WORLD_PX = 512;

/**
 * Spots are counted through a hash table and not a grid, so its size does not
 * depend on the screen. A power of two, many times the spots a screen has: the
 * few that collide move the mean by a percent or two.
 */
const TABLE_SIZE = 1 << 17;
const seenIn = new Int32Array(TABLE_SIZE);
let pass = 0;

/**
 * Measures the vehicles inside `box` that are placed and not `hidden`. A box
 * without extent (no viewport yet) counts them all, as the culling does.
 */
export function measureCrowding(
  store: CrowdingSource,
  hidden: ArrayLike<number>,
  { west, south, east, north }: Box,
  zoom: number
): Crowding {
  const cull = east - west > 1e-9 && north - south > 1e-9;
  const spotPx = SPOT_CAR_LENGTHS * carPxForZoom(zoom, metersPerPixelAt(zoom, (south + north) / 2));
  const spotsPerLng = (WORLD_PX * 2 ** zoom) / 360 / spotPx;
  // Mercator stretches latitude; over one screen, by as good as one factor.
  const spotsPerLat = spotsPerLng / Math.cos((((south + north) / 2) * Math.PI) / 180);

  pass += 1;
  let vehicles = 0;
  let spots = 0;
  for (let slot = 0; slot < store.slots; slot++) {
    const lat = store.lat[slot];
    const lng = store.lng[slot];
    if ((lat === 0 && lng === 0) || hidden[slot] || !store.infoAt(slot)) continue;
    if (cull && (lng < west || lng > east || lat < south || lat > north)) continue;
    vehicles += 1;
    const x = Math.floor(lng * spotsPerLng);
    const y = Math.floor(lat * spotsPerLat);
    const key = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & (TABLE_SIZE - 1);
    if (seenIn[key] !== pass) {
      seenIn[key] = pass;
      spots += 1;
    }
  }
  return { vehicles, perSpot: spots === 0 ? 0 : vehicles / spots };
}
