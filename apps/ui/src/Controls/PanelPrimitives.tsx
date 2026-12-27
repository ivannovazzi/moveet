import {
  createContext,
  useContext,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { PlusIcon } from "@/components/Icons";
import { Button } from "@/components/ui/button";
import { plainError } from "@/lib/plainError";
import { cn } from "@/lib/utils";

/**
 * When a panel is hosted inside chrome that already renders its own title
 * (e.g. the Monitor dock panel, which shows an eyebrow/title + a mini tab
 * strip), that chrome wraps the leaf in `<SuppressPanelHeader>` so the leaf's
 * own `PanelHeader` collapses to nothing instead of stacking a duplicate
 * title. Defaults to `false`, so every standalone usage is unaffected.
 */
const SuppressPanelHeaderContext = createContext(false);

export function SuppressPanelHeader({ children }: { children: ReactNode }) {
  return (
    <SuppressPanelHeaderContext.Provider value={true}>
      {children}
    </SuppressPanelHeaderContext.Provider>
  );
}

interface PanelHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  titleAs?: "h2" | "h3";
}

export function PanelHeader({
  eyebrow,
  title,
  subtitle,
  badge,
  titleAs = "h2",
  className,
  ...props
}: PanelHeaderProps) {
  const TitleTag = titleAs;
  const suppressed = useContext(SuppressPanelHeaderContext);

  // Hosted inside chrome that already owns the title — render nothing so we
  // don't stack a second header (in-body controls live outside PanelHeader).
  if (suppressed) return null;

  return (
    <div
      {...props}
      className={cn("flex-shrink-0 border-b border-border-soft px-4 py-3", className)}
    >
      {eyebrow ? (
        <div className="mb-1 text-meta font-medium text-muted-foreground">{eyebrow}</div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <TitleTag className="min-w-0 truncate text-label font-semibold text-foreground">
          {title}
        </TitleTag>
        {badge ? <div className="inline-flex flex-shrink-0 items-center gap-2">{badge}</div> : null}
      </div>
      {subtitle ? (
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{subtitle}</p>
      ) : null}
    </div>
  );
}

interface PanelBodyProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  padded?: boolean;
  scrollable?: boolean;
}

export function PanelBody({
  children,
  padded = true,
  scrollable = true,
  className,
  ...props
}: PanelBodyProps) {
  return (
    <div
      {...props}
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        // Lists and the toolbar run edge to edge and carry the gutter in
        // their rows, so they give the body's own padding back.
        padded &&
          "px-4 py-3 [&>[data-list]]:-mx-4 [&>[data-panel-toolbar]]:-mx-4 [&>[data-panel-toolbar]:first-child]:-mt-3",
        scrollable && "overflow-y-auto",
        className
      )}
    >
      {children}
    </div>
  );
}

interface PanelBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode;
  tone?: "neutral" | "active" | "healthy" | "warning";
}

const badgeToneClasses: Record<NonNullable<PanelBadgeProps["tone"]>, string> = {
  neutral: "border-border text-foreground",
  active: "border-accent/40 bg-accent/10 text-accent",
  healthy: "border-status-ok/30 bg-status-ok/10 text-status-ok",
  warning: "border-status-warn/30 bg-status-warn/10 text-status-warn",
};

export function PanelBadge({ children, tone = "active", className, ...props }: PanelBadgeProps) {
  return (
    <span
      {...props}
      data-tone={tone}
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-sm border px-1.5 text-micro font-medium tabular-nums",
        badgeToneClasses[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

interface PanelToolbarProps extends HTMLAttributes<HTMLDivElement> {
  /** What the panel holds, in a few words: "5 geofences, 1 off". */
  summary?: ReactNode;
  /** The panel's actions, the one that creates something last. */
  children?: ReactNode;
}

/**
 * The first line of a panel: what is in it on the left, what can be done on the
 * right. Every panel that creates something does it from here, so that the key
 * is in one place whichever list is open.
 */
export function PanelToolbar({ summary, children, className, ...props }: PanelToolbarProps) {
  return (
    <div
      {...props}
      data-panel-toolbar=""
      className={cn(
        "flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-soft px-4 py-1.5",
        className
      )}
    >
      <div className="min-w-0 flex-1 text-meta tabular-nums text-muted-foreground">{summary}</div>
      {children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </div>
  );
}

/** The one key that makes something new. */
export function CreateButton({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button type="button" size="sm" variant="default" {...props}>
      <PlusIcon />
      {children}
    </Button>
  );
}

interface PanelEmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  children: ReactNode;
  /** What is missing, in two or three words. The rest says how to get it. */
  title?: ReactNode;
  /** A glyph above the message: the one the section's tab or map tool uses. */
  icon?: ReactNode;
}

/** Nothing to list. Text on the panel, on the dots that stand for empty ground. */
export function PanelEmptyState({
  children,
  title,
  icon,
  className,
  ...props
}: PanelEmptyStateProps) {
  return (
    <div
      {...props}
      // The last thing in a panel takes the rest of it, so that the dots end where the
      // panel does.
      className={cn(
        "dotted relative flex flex-col items-center gap-1 px-6 py-12 text-center last:grow",
        className
      )}
    >
      {icon ? (
        <span className="mb-3 flex size-10 items-center justify-center rounded-[0.75rem] border border-border bg-popover sheen text-muted-foreground [&_svg]:size-5 [&_svg]:stroke-[1.5]">
          {icon}
        </span>
      ) : null}
      {title ? <p className="text-label font-medium text-foreground">{title}</p> : null}
      {children ? (
        <div className="max-w-[38ch] text-balance text-meta text-muted-foreground">{children}</div>
      ) : null}
    </div>
  );
}

interface PanelLoadingStateProps extends HTMLAttributes<HTMLDivElement> {
  /** Optional loading message; defaults to "Loading…". */
  children?: ReactNode;
}

/**
 * Rows on their way, in the shape they will have, so that nothing jumps when they
 * arrive. The message is for a screen reader: on screen the shape says it.
 */
export function PanelLoadingState({ children, className, ...props }: PanelLoadingStateProps) {
  return (
    <div {...props} role="status" aria-live="polite" className={cn("flex flex-col", className)}>
      <span className="sr-only">{children ?? "Loading…"}</span>
      {["w-2/5", "w-1/2", "w-1/3"].map((width) => (
        <span
          key={width}
          aria-hidden="true"
          className="flex h-12 flex-col justify-center gap-2 border-t border-border-soft px-4 first:border-t-0"
        >
          <span className={cn("h-2.5 animate-pulse rounded-sm bg-foreground/[0.09]", width)} />
          <span className="h-2 w-3/5 animate-pulse rounded-sm bg-foreground/[0.05]" />
        </span>
      ))}
    </div>
  );
}

interface PanelErrorStateProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Shows a button to try again. Pair it with `useReconnect` for what the simulator serves. */
  onRetry?: () => void;
}

/** Something failed: what, and the way to try again, on one line where it fits. */
export function PanelErrorState({ children, onRetry, className, ...props }: PanelErrorStateProps) {
  return (
    <div
      {...props}
      role="alert"
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-status-error/10 px-3 py-2 text-meta text-status-error",
        className
      )}
    >
      <span className="min-w-0 flex-1">
        {typeof children === "string" ? plainError(children) : children}
      </span>
      {onRetry && (
        <Button variant="outline" size="xs" className="text-foreground" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

interface PanelProgressProps {
  /** What is under way, for a screen reader. */
  label: string;
  /** 0 to 100. */
  percent: number;
  /** How far it is, in its own units: "Step 4 / 12". */
  left?: ReactNode;
  /** Defaults to the percentage. */
  right?: ReactNode;
  className?: string;
}

/** A bar for work whose end is known. */
export function PanelProgress({ label, percent, left, right, className }: PanelProgressProps) {
  const value = Math.min(100, Math.max(0, percent));
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex justify-between gap-3 text-meta tabular-nums text-muted-foreground">
        <span className="min-w-0 truncate">{left}</span>
        <span className="shrink-0">{right ?? `${Math.round(value)}%`}</span>
      </div>
      <div
        className="h-1 overflow-hidden rounded-full bg-foreground/[0.09]"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value)}
      >
        <div
          className="h-full fill-progress transition-[width] duration-normal ease-standard"
          style={{ width: `${value}%` }}
        />
      </div>
    </div>
  );
}

interface PanelSectionLabelProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode;
}

/** The heading of a section inside a panel (`Eyebrow` in the dock's kit). */
export function PanelSectionLabel({ children, className, ...props }: PanelSectionLabelProps) {
  return (
    <span {...props} className={cn("text-meta font-semibold text-foreground/90", className)}>
      {children}
    </span>
  );
}
