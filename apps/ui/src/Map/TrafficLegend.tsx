import { TrafficIcon } from "@/components/Icons";
import { cn } from "@/lib/utils";
import { LEGEND_CARD, LEGEND_ENTRY, LEGEND_LIST, LEGEND_SUBTITLE, LegendTitle } from "./LegendCard";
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
      <LegendTitle icon={TrafficIcon} className="legend-line:hidden">
        Traffic
      </LegendTitle>
      <figcaption className={LEGEND_SUBTITLE}>Speed against an empty road</figcaption>
      <ul className={LEGEND_LIST}>
        {TRAFFIC_LEVELS.map(({ level, label, token }) => (
          <li key={level} className={LEGEND_ENTRY}>
            <span
              aria-hidden="true"
              className="w-4 shrink-0 rounded-full legend-line:w-2.5"
              style={{ backgroundColor: token, height: 2 + level }}
            />
            {label}
          </li>
        ))}
        <li className={LEGEND_ENTRY}>
          <span
            aria-hidden="true"
            className="h-1.5 w-4 shrink-0 rounded-full legend-line:w-2.5"
            style={{ backgroundImage: CLOSED_BANDS }}
          />
          {TRAFFIC_CLOSED.label}
        </li>
      </ul>
    </figure>
  );
}
