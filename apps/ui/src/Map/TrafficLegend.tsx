import { TrafficIcon } from "@/components/Icons";
import { cn } from "@/lib/utils";
import { LEGEND_CARD, LEGEND_LIST, LEGEND_SUBTITLE, LegendTitle } from "./LegendCard";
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
      className={cn("pointer-events-none animate-fade-up", LEGEND_CARD)}
    >
      <LegendTitle icon={TrafficIcon} className="legend-line:hidden">
        Traffic
      </LegendTitle>
      <figcaption className={LEGEND_SUBTITLE}>Speed against an empty road</figcaption>
      <ul className={LEGEND_LIST}>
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
