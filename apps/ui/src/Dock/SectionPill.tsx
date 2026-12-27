import { forwardRef } from "react";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import type { DockBadge, DockSection } from "./dockSections";

/** Where focus goes back to when the section it opened is closed. */
export const sectionKeyId = (id: DockSection["id"]) => `section-key-${id}`;

export interface SectionPillProps {
  section: DockSection;
  /** This section's buttons are open in the dock. */
  active: boolean;
  badge?: DockBadge;
  onClick: (event: React.MouseEvent) => void;
}

/**
 * One of the four section keys, always in the same place, its name beside its
 * icon: four pictures do not say which of them holds the jobs.
 *
 * Selected, the key is lit: a soft accent ground inside its cell (`cell-on`).
 *
 * A lit key is also the way back: pressing it collapses the section, which is
 * why its buttons carry no close button of their own.
 */
const SectionPill = forwardRef<HTMLButtonElement, SectionPillProps>(function SectionPill(
  { section, active, badge, onClick },
  ref
) {
  const label = active
    ? `Collapse ${section.label}`
    : badge
      ? `${section.label}: ${badge.label}`
      : section.label;
  return (
    <Tip label={label} keys={active ? "Esc" : undefined}>
      <button
        ref={ref}
        type="button"
        id={sectionKeyId(section.id)}
        aria-expanded={active}
        aria-controls="console-panel"
        onClick={onClick}
        className={cn(
          "group relative flex h-10 shrink-0 items-center justify-center gap-1.5 px-3 phone:grow phone:px-1.5",
          "cell transition-colors duration-fast ease-standard",
          "[&_svg]:size-4",
          active
            ? "cell-on text-foreground [&_svg]:text-accent-ink"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        {section.icon}
        <span className="text-meta font-medium leading-none">{section.label}</span>
        {badge && badge.count > 0 && (
          <span
            className={cn(
              "absolute left-[1.125rem] top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-sm",
              "px-[3px] text-badge font-semibold leading-none tabular-nums text-white",
              badge.tone === "error" ? "bg-error-solid" : "bg-accent-solid"
            )}
          >
            <span aria-hidden>{badge.count > 9 ? "9+" : badge.count}</span>
            <span className="sr-only"> {badge.label}</span>
          </span>
        )}
      </button>
    </Tip>
  );
});

export default SectionPill;
