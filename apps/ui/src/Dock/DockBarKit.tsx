import { cn } from "@/lib/utils";
import type { StatusTone } from "./DockPanelKit";

/**
 * Shared chrome for the dock *bar* (the 40px transport strip), as distinct from
 * `DockPanelKit`, which dresses the panel that opens above it. Everything the
 * bar draws — transport buttons, keycaps, rail actions, tone tints — comes from
 * here so the three centre-slot states (launcher, mode rail, replay rail) read
 * as one instrument rather than three components that happen to be adjacent.
 */

/** A 40px cell of the bar holding one icon — the transport/rail unit. */
export function IconButton({
  children,
  className,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center text-muted-foreground",
        "cell transition-colors duration-fast ease-standard hover:text-foreground",
        "disabled:pointer-events-none disabled:opacity-40",
        "[&_svg]:size-4",
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** A keycap. Always paired with the action it triggers, never on its own. */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "rounded-sm border border-border bg-foreground/[0.04] px-1 py-0.5",
        "font-sans text-micro font-medium leading-none text-muted-foreground",
        className
      )}
    >
      {children}
    </kbd>
  );
}

const RAIL_BUTTON_VARIANT = {
  /** The mode's Enter action. One per rail, filled, accent. */
  primary: cn("fill-accent", "disabled:pointer-events-none disabled:opacity-40"),
  /** Leaving / cancelling. Quiet, bordered. */
  quiet: cn(
    "border border-input text-foreground hover:border-foreground/50 hover:bg-hover active:bg-press",
    "disabled:pointer-events-none disabled:opacity-40"
  ),
  /** Destructive confirmation inside the guard prompt. */
  danger: "fill-danger",
} as const;

/** A compact action button sized for the bar (28px tall). */
export function RailButton({
  variant = "quiet",
  keycap,
  children,
  className,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof RAIL_BUTTON_VARIANT;
  /** Trailing keycap, e.g. the Enter/Esc that does the same thing. */
  keycap?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control px-2.5",
        "text-meta font-medium transition-[background-color,border-color,color,filter] duration-fast ease-standard",
        "focus-ring",
        RAIL_BUTTON_VARIANT[variant],
        className
      )}
      {...rest}
    >
      {children}
      {keycap && (
        <Kbd className={cn("phone:hidden", variant === "primary" && "border-white/50 text-white")}>
          {keycap}
        </Kbd>
      )}
    </button>
  );
}

/**
 * The tone a whole dock surface takes while it is holding something: a wash
 * only, no ring. The surface already has a border and a machined edge, so a
 * second inset line on top of it read as a box inside a box.
 */
export const TONE_TINT: Record<StatusTone, string> = {
  accent: "bg-accent/[0.07]",
  ok: "bg-status-ok/[0.07]",
  warn: "bg-status-warn/[0.08]",
  error: "bg-status-error/[0.08]",
  idle: "bg-foreground/[0.03]",
};

/** The mode's name in the rail. */
export function RailLabel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("whitespace-nowrap text-label font-semibold leading-none", className)}>
      {children}
    </span>
  );
}

/** A small indeterminate spinner matching the rail's type size. */
export function RailSpinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-transparent border-l-current border-t-current",
        className
      )}
    />
  );
}
