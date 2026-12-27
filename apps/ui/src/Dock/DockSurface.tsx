import { forwardRef } from "react";
import { cn } from "@/lib/utils";

export type DockSurfaceVariant = "bar" | "panel";

export interface DockSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `bar` for a dock row surface, `panel` for floating content above one. */
  variant?: DockSurfaceVariant;
}

/**
 * The one surface every floating piece of the dock is made of: the main dock, the
 * sections dock, the lamps, and the panels that open above them. The same ground,
 * the same hairline, the same corner, so the dock reads as one instrument however
 * many of its parts are on screen.
 *
 * A `bar` is 40px high with no padding: its keys are cells that run from edge to
 * edge, with a hairline between two. Search is the same height, so the bars line
 * up across the map.
 */
const DockSurface = forwardRef<HTMLDivElement, DockSurfaceProps>(function DockSurface(
  { variant = "bar", className, ...rest },
  ref
) {
  return (
    <div
      ref={ref}
      className={cn(
        "rounded-surface border border-border bg-card sheen shadow-elevated",
        variant === "bar" &&
          cn(
            "flex min-h-10 shrink-0 items-stretch overflow-hidden",
            // The row that holds the bars spans the viewport and is click-
            // through, so each bar claims its own pointer events — and only
            // once the app has painted in.
            "pointer-events-none [[data-ready]_&]:pointer-events-auto"
          ),
        variant === "panel" && "overflow-hidden bg-popover shadow-floating",
        className
      )}
      {...rest}
    />
  );
});

export default DockSurface;
