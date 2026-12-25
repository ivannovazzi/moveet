import { TrafficIcon } from "@/components/Icons";
import { cn } from "@/lib/utils";
import { LEGEND_CARD, LEGEND_SUBTITLE, LegendTitle } from "./LegendCard";
import { TRAFFIC_CLOSED, TRAFFIC_LEVELS } from "./trafficRoads";

const CLOSED_BANDS = `repeating-linear-gradient(90deg, ${TRAFFIC_CLOSED.token} 0 4px, ${TRAFFIC_CLOSED.gapToken} 4px 8px)`;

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
      <LegendTitle icon={TrafficIcon}>Traffic</LegendTitle>
      <figcaption className={LEGEND_SUBTITLE}>Speed against an empty road</figcaption>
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
        <li className="flex items-center gap-1.5 text-micro text-foreground">
          <span
            aria-hidden="true"
            className="h-1.5 w-4 shrink-0 rounded-full"
            style={{ backgroundImage: CLOSED_BANDS }}
          />
          {TRAFFIC_CLOSED.label}
        </li>
      </ul>
    </figure>
  );
}
