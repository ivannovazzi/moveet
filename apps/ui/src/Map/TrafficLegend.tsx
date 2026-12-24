import { TrafficIcon } from "@/components/Icons";
import { TRAFFIC_LEVELS } from "./trafficRoads";

/**
 * What the traffic colours mean. The swatches take their colours from the list
 * the map draws from, and get thicker the same way.
 */
export default function TrafficLegend() {
  return (
    <figure
      aria-label="Traffic"
      data-testid="traffic-legend"
      className="pointer-events-none w-full animate-fade-up rounded-lg border border-border surface-glass glass-frost p-2.5 shadow-elevated"
    >
      <div className="flex items-center gap-1.5">
        <TrafficIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate text-meta font-medium tracking-tight text-foreground">
          Traffic
        </span>
      </div>
      <figcaption className="mt-0.5 text-micro text-muted-foreground">
        Speed against an empty road
      </figcaption>
      <ul className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
        {TRAFFIC_LEVELS.map(({ level, label, token }) => (
          <li key={level} className="flex items-center gap-1.5 text-micro text-foreground">
            <span
              aria-hidden="true"
              className="w-4 shrink-0 rounded-full"
              style={{ backgroundColor: token, height: 2 + level }}
            />
            {label}
          </li>
        ))}
      </ul>
    </figure>
  );
}
