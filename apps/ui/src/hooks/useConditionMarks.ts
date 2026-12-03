import { useMemo, useRef } from "react";
import { resolveVehicleMarks, type VehicleMark } from "@/lib/conditions";
import type { ConditionDTO } from "@moveet/shared-types";
import type { Fleet, Vehicle } from "@/types";

const NO_MARKS: ReadonlyMap<string, VehicleMark> = new Map();

function sameMarks(a: ReadonlyMap<string, VehicleMark>, b: ReadonlyMap<string, VehicleMark>) {
  if (a.size !== b.size) return false;
  for (const [id, mark] of b) if (a.get(id) !== mark) return false;
  return true;
}

/**
 * vehicleId -> condition mark for the map. Recomputed on the throttled (1 Hz)
 * vehicle snapshot, a condition change or a condition boundary (`clock`), and
 * handed back as the SAME map when nothing changed, so the vehicle layer's
 * dirty check does not re-publish every second for an unchanged set.
 */
export function useConditionMarks(
  conditions: ConditionDTO[],
  clock: number,
  vehicles: Vehicle[],
  vehicleFleetMap: Map<string, Fleet>,
  seed: number
): ReadonlyMap<string, VehicleMark> {
  const previous = useRef(NO_MARKS);
  return useMemo(() => {
    if (conditions.length === 0) {
      previous.current = NO_MARKS;
      return NO_MARKS;
    }
    const facts = vehicles.map((v) => ({
      id: v.id,
      type: v.type,
      fleetId: vehicleFleetMap.get(v.id)?.id ?? v.fleetId,
    }));
    const next = resolveVehicleMarks(conditions, facts, seed, Math.max(clock, Date.now()));
    if (sameMarks(previous.current, next)) return previous.current;
    previous.current = next;
    return next;
  }, [conditions, clock, vehicles, vehicleFleetMap, seed]);
}
