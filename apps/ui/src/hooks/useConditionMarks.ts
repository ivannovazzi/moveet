import { useMemo, useRef } from "react";
import { resolveVehicleMarks, type VehicleMark } from "@/lib/conditions";
import { simulatedNow } from "@/lib/simulatedTime";
import type { ConditionDTO } from "@moveet/shared-types";

const NO_MARKS: ReadonlyMap<string, VehicleMark> = new Map();

function sameMarks(a: ReadonlyMap<string, VehicleMark>, b: ReadonlyMap<string, VehicleMark>) {
  if (a.size !== b.size) return false;
  for (const [id, mark] of b) if (a.get(id) !== mark) return false;
  return true;
}

/**
 * vehicleId -> condition mark for the map, from the members the simulator
 * publishes on each condition. Recomputed on a condition change or a
 * condition boundary (`clock`), and handed back as the SAME map when nothing
 * changed, so the vehicle layer's dirty check does not re-publish.
 */
export function useConditionMarks(
  conditions: ConditionDTO[],
  clock: number
): ReadonlyMap<string, VehicleMark> {
  const previous = useRef(NO_MARKS);
  return useMemo(() => {
    if (conditions.length === 0) {
      previous.current = NO_MARKS;
      return NO_MARKS;
    }
    const next = resolveVehicleMarks(conditions, Math.max(clock, simulatedNow()));
    if (sameMarks(previous.current, next)) return previous.current;
    previous.current = next;
    return next;
  }, [conditions, clock]);
}
