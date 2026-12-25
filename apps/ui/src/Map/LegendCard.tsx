import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The card every legend is drawn on. */
export const LEGEND_CARD =
  "w-full rounded-surface border border-border surface-glass glass-frost p-2.5 shadow-elevated legend-line:w-fit legend-line:max-w-full legend-line:px-1.5 legend-line:py-1";

/** The entries of a legend: two columns on a card, or one after the other in a line. */
export const LEGEND_LIST =
  "mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1.5 legend-line:mt-0 legend-line:flex legend-line:flex-wrap legend-line:gap-x-2 legend-line:gap-y-0";

export const LEGEND_ENTRY =
  "flex items-center gap-1.5 text-micro text-foreground legend-line:gap-1";

/** What the legend explains, and in smaller type in which terms. */
export function LegendTitle({
  icon: Icon,
  className,
  children,
}: {
  icon?: LucideIcon;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      {Icon && <Icon className="size-3 shrink-0 text-muted-foreground" />}
      <span className="truncate text-meta font-semibold text-foreground/90">{children}</span>
    </div>
  );
}

export const LEGEND_SUBTITLE = "mt-0.5 text-micro text-muted-foreground legend-line:hidden";
