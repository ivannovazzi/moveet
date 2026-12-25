import type { VehicleType } from "@/types";

/**
 * The vehicle types, in the order they are listed, with what tells them apart.
 *
 * `color` references the `--color-vehicle-*` tokens (tokens.css) that the map
 * resolves for its vehicles. `dot` is the outline of the type's dot, further out
 * than the shape of a vehicle can be made out: an SVG path around 0,0 in a box of
 * 128, drawn by the map and by its legend alike. So the types do not hang on
 * colour alone.
 */
export const VEHICLE_TYPES: readonly {
  type: VehicleType;
  label: string;
  color: string;
  dot: string;
}[] = [
  {
    type: "car",
    label: "Car",
    color: "var(--color-vehicle-car)",
    dot: "M-42 0A42 42 0 1 1 42 0A42 42 0 1 1 -42 0Z",
  },
  {
    type: "truck",
    label: "Truck",
    color: "var(--color-vehicle-truck)",
    dot: "M-38 -38H38V38H-38Z",
  },
  {
    type: "motorcycle",
    label: "Moto",
    color: "var(--color-vehicle-motorcycle)",
    dot: "M0 -49L49 0L0 49L-49 0Z",
  },
  {
    type: "ambulance",
    label: "Ambulance",
    color: "var(--color-vehicle-ambulance)",
    dot: "M-17 -48H17V-17H48V17H17V48H-17V17H-48V-17H-17Z",
  },
  {
    type: "bus",
    label: "Bus",
    color: "var(--color-vehicle-bus)",
    dot: "M-49 -26H49V26H-49Z",
  },
];
