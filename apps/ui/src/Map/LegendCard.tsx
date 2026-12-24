import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** The card every legend is drawn on. */
export const LEGEND_CARD =
  "w-full rounded-surface border border-border surface-glass glass-frost p-2.5 shadow-elevated";

/** What the legend explains, and in smaller type in which terms. */
export function LegendTitle({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      {Icon && <Icon className="size-3 shrink-0 text-muted-foreground" />}
      <span className="truncate text-meta font-semibold text-foreground/90">{children}</span>
    </div>
  );
}

export const LEGEND_SUBTITLE = "mt-0.5 text-micro text-muted-foreground";
