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
 * One of the four section keys, always in the same place, its name under its
 * icon: four pictures do not say which of them holds the jobs.
 *
 * Selected, the key takes the selected ground and a 2px accent bar at the bottom
 * edge.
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
          "group relative flex h-[2.625rem] w-14 shrink-0 flex-col items-center justify-center gap-1 self-center rounded-md",
          "transition-[background-color,color,box-shadow] duration-fast ease-standard",
          "focus-ring",
          "[&_svg]:relative [&_svg]:size-[1.0625rem]",
          active
            ? "bg-selected text-foreground [&_svg]:text-accent-ink"
            : "text-muted-foreground hover:bg-hover hover:text-foreground active:bg-press"
        )}
      >
        {section.icon}
        <span className="text-micro font-medium leading-none">{section.label}</span>
        {/* the key's lit edge, seated where its buttons unfold */}
        <span
          aria-hidden
          className={cn(
            "absolute inset-x-4 bottom-0 h-[2px] rounded-full transition-[opacity,scale] duration-normal ease-emphasized",
            active ? "bg-accent opacity-100" : "scale-x-50 bg-accent opacity-0"
          )}
        />
        {badge && badge.count > 0 && (
          <span
            className={cn(
              "absolute right-1.5 top-0.5 flex h-[0.9375rem] min-w-[0.9375rem] items-center justify-center rounded-full",
              "border-[1.5px] border-glass-bot px-[3px] text-badge font-semibold leading-none tabular-nums text-white",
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
