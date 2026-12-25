import { memo } from "react";
import { cn } from "@/lib/utils";
import type { Fleet, Vehicle, VehicleType } from "@/types";
import { CarIcon } from "@/components/Icons";
import { LEGEND_CARD, LEGEND_LIST, LegendTitle } from "./LegendCard";
import { renderInSlot, useLegendSlot, type LegendSlot } from "./LegendStack";
import { useDensityReplacing } from "./Vehicle/densityGate";
import { DOT_OUTLINE_WIDTH } from "./Vehicle/vehicleIconAtlas";
import { VEHICLE_TYPES } from "./Vehicle/vehicleTypes";

interface VehicleLegendProps {
  vehicles: Vehicle[];
  vehicleFleetMap: Map<string, Fleet>;
  hiddenVehicleTypes: Set<VehicleType>;
  legendSlot?: LegendSlot;
}

/**
 * What the vehicles on the map are: the shape and colour of each type that is
 * there. Not while the density view stands in for them, which has a legend of
 * its own.
 *
 * A vehicle in a fleet has the colour of the fleet, so a type that is only found
 * in fleets is listed with its shape and no colour. `FleetLegend` has those.
 */
export default function VehicleLegend({
  vehicles,
  vehicleFleetMap,
  hiddenVehicleTypes,
  legendSlot,
}: VehicleLegendProps) {
  const slot = useLegendSlot();
  const replaced = useDensityReplacing();
  if (replaced) return null;

  const present = new Set<VehicleType>();
  const colored = new Set<VehicleType>();
  for (const { id, type } of vehicles) {
    present.add(type);
    if (!vehicleFleetMap.has(id)) colored.add(type);
  }
  const shown = VEHICLE_TYPES.filter(
    ({ type }) => present.has(type) && !hiddenVehicleTypes.has(type)
  );
  if (shown.length === 0) return null;
  const key = shown.map(({ type }) => (colored.has(type) ? type : `${type}:plain`)).join(" ");
  return renderInSlot(legendSlot ?? slot, "vehicles", <Card entries={key} />);
}

/** Takes its entries as one string, so that it is left alone while vehicles move. */
const Card = memo(function Card({ entries }: { entries: string }) {
  return (
    <figure
      aria-label="Vehicles"
      data-testid="vehicle-legend"
      className={cn("pointer-events-none animate-fade-up", LEGEND_CARD)}
    >
      <LegendTitle icon={CarIcon} className="legend-line:hidden">
        Vehicles
      </LegendTitle>
      <ul className={LEGEND_LIST}>
        {entries.split(" ").map((entry) => {
          const [name, plain] = entry.split(":");
          const type = VEHICLE_TYPES.find((known) => known.type === name);
          if (!type) return null;
          return (
            <li key={name} className="flex items-center gap-1.5 text-micro text-foreground">
              <svg
                aria-hidden="true"
                viewBox="-64 -64 128 128"
                className="size-3 shrink-0"
                fill={plain ? "var(--color-vehicle-fill)" : type.color}
                stroke="var(--color-map-casing)"
                strokeWidth={DOT_OUTLINE_WIDTH}
                strokeLinejoin="round"
                paintOrder="stroke"
              >
                <path d={type.dot} />
              </svg>
              {type.label}
            </li>
          );
        })}
      </ul>
    </figure>
  );
});
