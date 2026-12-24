import { z } from "zod";
import type { VehicleType } from "../types";

/** Every vehicle type there is. */
export const VEHICLE_TYPES = [
  "car",
  "truck",
  "motorcycle",
  "ambulance",
  "bus",
] as const satisfies readonly VehicleType[];

export const vehicleTypeSchema = z.enum(VEHICLE_TYPES);

const known = `${VEHICLE_TYPES.slice(0, -1).join(", ")} or ${VEHICLE_TYPES.at(-1)}`;

/** How many vehicles of each type. */
export const vehicleCountsSchema = z.partialRecord(
  vehicleTypeSchema,
  z.number().int().nonnegative(),
  {
    // zod reports unknown keys here, but its type for this callback leaves that out.
    error: (issue: { code?: string; keys?: string[] }) => {
      if (issue.code !== "unrecognized_keys") return undefined;
      const names = issue.keys?.map((name) => `"${name}"`).join(", ");
      return `Unknown vehicle type ${names}. Use ${known}`;
    },
  }
);
