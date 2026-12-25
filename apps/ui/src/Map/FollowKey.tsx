import { useLayoutEffect } from "react";
import { FollowIcon, FollowingIcon } from "@/components/Icons";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";

export interface FollowKeyProps {
  /** The selected vehicle's name. */
  name: string;
  /** The camera is staying with it. */
  on: boolean;
  onToggle: () => void;
  /** It stands beside the status lamps, where a phone has the room for it. */
  inBand?: boolean;
}

/**
 * Keeps the map on the selected vehicle. It stands over the map rather than in
 * the inspector, because a vehicle picked on the map does not open the console,
 * and because moving the map by hand turns it off again: that has to be seen
 * where it happens.
 */
export default function FollowKey({ name, on, onToggle, inBand = false }: FollowKeyProps) {
  // The toasts come in at the same spot. While this is up they start below it.
  useLayoutEffect(() => {
    if (inBand) return;
    const root = document.documentElement.style;
    root.setProperty("--shell-follow", "2.75rem");
    return () => {
      root.removeProperty("--shell-follow");
    };
  }, [inBand]);

  return (
    <div className="pointer-events-auto max-w-full rounded-surface border border-border surface-glass glass-frost p-1 shadow-elevated">
      <Tip label={on ? "Stop following" : "Keep the map on this vehicle"} keys="F" side="bottom">
        <button
          type="button"
          aria-pressed={on}
          onClick={onToggle}
          className={cn(
            "flex h-7 max-w-full cursor-pointer items-center gap-2 rounded-md px-2.5 text-meta font-medium",
            "transition-[background-color,color] duration-fast ease-standard",
            "hover:bg-hover hover:text-foreground active:bg-press focus-ring",
            "[&_svg]:size-4 [&_svg]:shrink-0",
            on
              ? "bg-selected text-accent-ink hover:bg-selected hover:text-accent-ink"
              : "text-muted-foreground"
          )}
        >
          {on ? <FollowingIcon /> : <FollowIcon />}
          <span className="min-w-0 truncate">Follow {name}</span>
        </button>
      </Tip>
    </div>
  );
}
