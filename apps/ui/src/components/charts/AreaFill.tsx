import { useId } from "react";
import { chartTheme } from "./chartTheme";

/**
 * The wash under a line, as the `fill` to give the area and the definition that
 * goes in the same svg.
 */
export function useAreaFill(hue: string) {
  // As it comes, the id has characters that `url(#…)` does not take.
  const id = `area-${useId().replace(/\W/g, "")}`;
  return {
    fill: `url(#${id})`,
    definition: (
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={hue} stopOpacity={chartTheme.areaOpacity} />
          <stop offset="1" stopColor={hue} stopOpacity={0} />
        </linearGradient>
      </defs>
    ),
  };
}
