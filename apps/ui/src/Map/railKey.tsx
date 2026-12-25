import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** What every key of the left column is made of, with or without its name. */
export const RAIL_KEY = cn(
  "relative flex shrink-0 cursor-pointer items-center rounded-md",
  "transition-[background-color,color] duration-fast ease-standard",
  "hover:bg-hover hover:text-foreground active:bg-press focus-ring",
  "[&_svg]:size-4 [&_svg]:shrink-0",
  // The size of a finger, on a phone held sideways too.
  "map-low:pointer-coarse:min-h-10 map-low:pointer-coarse:min-w-10"
);

/** A key as a row, icon and name. Where there is no room, the bare key again. */
export const RAIL_KEY_NAMED = cn(
  "h-7 w-full gap-2.5 px-2",
  "map-low:size-[2.125rem] map-low:justify-center map-low:px-0"
);

/**
 * On and off. A bare key says it with its ground; beside a name that would be a
 * column of filled bars, so there the icon takes the colour and the name the
 * weight.
 */
export function railKeyState(on: boolean, named: boolean): string {
  if (!on) return "text-muted-foreground";
  return named
    ? "text-foreground [&_svg]:text-accent-ink map-low:bg-selected"
    : "bg-selected text-accent-ink hover:bg-selected hover:text-accent-ink";
}

export function RailName({ children }: { children: ReactNode }) {
  return <span className="min-w-0 truncate text-meta map-low:hidden">{children}</span>;
}
