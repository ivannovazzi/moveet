import type { POI, Road, Vehicle } from "@/types";

/** The title the console's header shows for whatever is selected. */
export function inspectorTitle(vehicle?: Vehicle, poi?: POI, road?: Road): string {
  if (vehicle) return vehicle.name;
  if (poi) return poi.name ?? "Point of interest";
  if (road) return road.name || "Unnamed road";
  return "Inspect";
}
