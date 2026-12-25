import type { GeoFence, GeoFenceType } from "@moveet/shared-types";

/**
 * The colour a geofence starts with, by its type: what the form offers, the map
 * draws and the list shows for one that has no colour of its own. Hex and not
 * tokens, because that is what a colour field takes and the simulator stores.
 *
 * Green, amber and red belong to the traffic on the roads, which these areas lie
 * over (geofenceColors.test.ts). The two types that vehicles may enter share one.
 */
export const GEOFENCE_COLORS: Record<GeoFenceType, string> = {
  restricted: "#cb36d6",
  delivery: "#3b82f6",
  monitoring: "#3b82f6",
};

export function geofenceColor({ color, type }: Pick<GeoFence, "color" | "type">): string {
  return color || GEOFENCE_COLORS[type];
}
