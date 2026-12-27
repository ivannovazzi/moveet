import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** What every key of the left column is made of, with or without its name. */
export const RAIL_KEY = cn(
  "relative flex shrink-0 cursor-pointer items-center",
  "cell transition-colors duration-fast ease-standard hover:text-foreground",
  "[&_svg]:size-4 [&_svg]:shrink-0",
  // The size of a finger, on a phone held sideways too.
  "map-low:pointer-coarse:min-h-10 map-low:pointer-coarse:min-w-10"
);

/** A key as a row, icon and name. Where there is no room, the bare key again. */
export const RAIL_KEY_NAMED = cn(
  "h-7 w-full gap-2.5 px-3 [--cell-inset:1px_4px] [--cell-radius:var(--radius-control)]",
  "map-low:h-[2.125rem] map-low:w-10 map-low:justify-center map-low:px-0 map-low:[--cell-inset:3px]"
);

/** A key without its name: a cell of the column. */
export const RAIL_KEY_BARE =
  "h-[2.125rem] w-10 justify-center [--cell-radius:var(--radius-control)]";

/**
 * On and off. A bare key says it with its ground; beside a name that would be a
 * column of filled bars, so there the icon takes the colour and the name the
 * weight.
 */
export function railKeyState(on: boolean, named: boolean): string {
  if (!on) return "text-muted-foreground";
  return named
    ? "text-foreground [&_svg]:text-accent-ink map-low:cell-on"
    : "cell-on text-accent-ink hover:text-accent-ink";
}

/**
 * The lamp at the end of a named row. Thirteen of them under each other say what
 * the map draws at one glance, which thirteen tinted icons did not.
 */
export function RailLamp({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "ml-auto size-[7px] rounded-full map-low:hidden",
        on
          ? "bg-accent-ink bg-[linear-gradient(to_bottom,var(--color-accent-ink),var(--color-accent))]"
          : "shadow-[inset_0_0_0_var(--hairline)_var(--color-muted-foreground)]"
      )}
    />
  );
}

export function RailName({ children }: { children: ReactNode }) {
  return <span className="min-w-0 truncate text-meta map-low:hidden">{children}</span>;
}
