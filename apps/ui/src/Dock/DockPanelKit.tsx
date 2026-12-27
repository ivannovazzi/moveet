import { CloseIcon } from "@/components/Icons";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import { onTabListKeyDown, tabStop } from "@/lib/rovingTabs";

/**
 * Shared building blocks for dock panel contents, encoding the approved
 * mockup's tight-technical density in one place so every panel (Fleet, Tempo,
 * Sinks, Monitor) reads as the same instrument. Panels compose these instead
 * of re-deriving spacing/type — keep new panel chrome here, not inline.
 *
 * Conventions:
 *  • digits line up with `tabular-nums` (see `mono`); a code font is for code
 *  • rows run edge to edge and are separated by hairlines, never boxed
 *  • everything starts on one 16px gutter (`px-4`), header, toolbar and rows
 *  • text is in sentence case; weight and colour rank it, not capitals
 *  • panel width is fixed by the surface that opens it — never set your own
 */

/** Apply to any element holding aligned digits (IDs, speeds, ETAs, clocks). */
export const mono = "tabular-nums";

export type StatusTone = "ok" | "warn" | "error" | "idle" | "accent";

const TONE_DOT: Record<StatusTone, string> = {
  ok: "bg-status-ok",
  warn: "bg-status-warn",
  error: "bg-status-error",
  idle: "bg-status-idle",
  accent: "bg-accent",
};

const TONE_TEXT: Record<StatusTone, string> = {
  ok: "text-status-ok",
  warn: "text-status-warn",
  error: "text-status-error",
  idle: "text-muted-foreground",
  accent: "text-accent",
};

/** Text colour for a semantic tone (shared with the dock bar's mode rail). */
export function toneTextClass(tone: StatusTone): string {
  return TONE_TEXT[tone];
}

/** Background fill for a semantic tone, used for dots and rails. */
export function toneFillClass(tone: StatusTone): string {
  return TONE_DOT[tone];
}

/** A 6px status lamp in the given semantic tone. */
export function StatusDot({ tone }: { tone: StatusTone }) {
  return <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />;
}

/** The heading of a section inside a panel. */
export function Eyebrow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("text-meta font-semibold text-foreground/90", className)}>{children}</div>
  );
}

/** A full-bleed hairline divider. */
export function Hairline() {
  return <div className="h-(--hairline) bg-border-soft" />;
}

/** A key in a panel's top right corner. */
export function PanelHeaderKey({
  label,
  keys,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tip label={label} keys={keys} side="bottom">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-control",
          "text-muted-foreground transition-colors duration-fast ease-standard",
          "hover:bg-hover hover:text-foreground active:bg-press",
          "focus-ring"
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

/**
 * The header every dock panel wears: what you opened and the way out on the
 * first line, the panel's own switch on a line of its own below it.
 *
 * They used to share one line. A section with five or six views then broke in
 * two beside its title, at a different place for every section.
 */
export function PanelHeaderRow({
  icon,
  title,
  children,
  right,
  onClose,
  closeLabel = "Close panel",
}: {
  /** Section glyph, sized to the title. */
  icon?: React.ReactNode;
  title: string;
  /** The panel's own switch (a tab strip), on the second line. */
  children?: React.ReactNode;
  /** Caller slot before the close button (a health chip, a count). */
  right?: React.ReactNode;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="flex shrink-0 flex-col border-b border-border-soft">
      <div className="flex h-10 items-center gap-2 pl-4 pr-1.5">
        <div className="flex min-w-0 items-center gap-2 text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
          {icon}
          {/* Takes the focus when the panel is opened from the keyboard. */}
          <h2
            data-panel-title=""
            tabIndex={-1}
            className="truncate rounded-sm text-title font-semibold tracking-[-0.01em] focus-ring"
          >
            {title}
          </h2>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {right}
          <PanelHeaderKey label={closeLabel} keys="Esc" onClick={onClose}>
            <CloseIcon className="size-4" />
          </PanelHeaderKey>
        </div>
      </div>
      {children}
    </div>
  );
}

export interface SegTab<T extends string> {
  value: T;
  label: string;
  /** Optional trailing count, rendered dimmed. */
  count?: number;
}

/**
 * Segmented sub-tabs: equal-width cells of one control, a hairline between two.
 * Use for a panel's primary content switch (List/Groups/Dispatch, etc.).
 */
export function SegTabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
}: {
  tabs: SegTab<T>[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      className="segmented cells-inset overflow-hidden rounded-control border border-input"
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onTabListKeyDown}
    >
      {tabs.map((t) => {
        const selected = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={tabStop(selected)}
            onClick={() => onChange(t.value)}
            className={cn(
              "flex h-7 flex-1 items-center justify-center gap-1.5 px-2 text-meta font-medium cell",
              "transition-colors duration-fast ease-standard",
              selected ? "cell-on text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
            {t.count != null && (
              <span
                className={cn(mono, "text-micro font-normal", selected && "text-foreground/85")}
              >
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The height every console view takes: what the header leaves, all of it. The
 * views used to be capped at 520px, from when they floated above the dock; the
 * console has the window's height and left a third of it empty.
 */
export const PANEL_BODY_H = "min-h-0 flex-1";

/**
 * Scrollable region for panel bodies that can overflow (lists, tables). Fills
 * the console; the panel surface itself stays put.
 */
export function PanelScroll({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn(PANEL_BODY_H, "overflow-y-auto", className)}>{children}</div>;
}

// ── shared list-row language (mockup `.list`/`.lrow`/`.tag`) ─────────────────
// The canonical dense row used across Sinks, Monitor, and Incidents. Lives here
// (not in a panel) so every panel renders the exact same stripe/label/meta
// rhythm instead of re-deriving it. `SevTone` is an alias of `StatusTone`.

export type SevTone = StatusTone;

const TAG_TONE: Record<SevTone, string> = {
  ok: "text-status-ok bg-status-ok/12",
  warn: "text-status-warn bg-status-warn/12",
  error: "text-status-error bg-status-error/12",
  idle: "text-muted-foreground bg-muted",
  accent: "text-accent bg-accent/12",
};

/** A state in a word, tinted by what it means. */
export function Tag({
  tone,
  className,
  children,
}: {
  tone: SevTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-sm px-1.5 py-px text-micro font-medium first-letter:uppercase",
        TAG_TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/** A group of chips of which one is on: the cells of one control. */
export const CHIP_GROUP = cn(
  "cells-inset flex shrink-0 overflow-hidden rounded-control border border-input",
  "[&>button]:cell [&>button]:bg-transparent! [&>button[aria-pressed=true]]:cell-on",
  "[&>button]:rounded-none [&>button]:border-y-0 [&>button]:border-r-0 [&>button]:border-border-soft",
  "[&>button:first-child]:border-l-0"
);

/**
 * A small on/off choice in a group: an effect, a strategy, a type. Pressed, it
 * is filled and outlined in the accent colour, so what is chosen can be told
 * from what is not without comparing two greys.
 */
export function Chip({
  pressed,
  className,
  ...props
}: { pressed: boolean } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        "h-6 rounded-control border px-2 text-meta font-medium",
        "transition-colors duration-fast ease-standard",
        "focus-ring",
        "disabled:cursor-not-allowed disabled:opacity-40",
        pressed
          ? "border-accent-ink bg-selected text-foreground"
          : "border-input text-muted-foreground enabled:hover:border-foreground/50 enabled:hover:bg-hover enabled:hover:text-foreground",
        className
      )}
      {...props}
    />
  );
}

/**
 * Column wrapper for a run of rows. It takes the panel's full width: a padded
 * `PanelBody` gives its lists the gutter back, so that the rows carry it.
 */
export function LList({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div data-list="" className={cn("flex flex-col", className)}>
      {children}
    </div>
  );
}

/** What every row in a panel is made of, for the lists that build their own. */
export const ROW = "border-t border-border-soft px-4 py-2 first:border-t-0";
/** A row that does something when pressed. */
export const ROW_ACTION =
  "transition-colors duration-fast ease-standard hover:bg-hover active:bg-press focus-ring-inset";

/**
 * A row of a panel list: a name over one quiet line about it, and on the right
 * its state, digits or controls. The one row spec for every panel list.
 *
 * The dot in front is there for a row that is in some state. Left out, the name
 * starts on the gutter: a mark on every row that says nothing is a stripe.
 */
export function LRow({
  tone,
  lead,
  primary,
  badge,
  secondary,
  meta,
  selected,
  className,
  onSelect,
  selectLabel,
}: {
  tone?: SevTone;
  /** In place of the dot: a colour swatch, an icon, a tick box. */
  lead?: React.ReactNode;
  primary: React.ReactNode;
  /** State beside the name: a `Tag`. */
  badge?: React.ReactNode;
  secondary?: React.ReactNode;
  meta?: React.ReactNode;
  /** The row the rest of the screen is about. */
  selected?: boolean;
  className?: string;
  /** Makes the row a control (locate it, open it). The meta slot keeps its own. */
  onSelect?: () => void;
  /** What `onSelect` does, naming the row: "Show JOB-0A7E on the map". */
  selectLabel?: string;
}) {
  const mark = lead ?? (tone && tone !== "idle" ? <StatusDot tone={tone} /> : null);
  return (
    <div
      className={cn(
        ROW,
        "group relative flex min-h-10 items-center gap-2.5",
        onSelect && "transition-colors duration-fast ease-standard hover:bg-hover active:bg-press",
        selected && "bg-selected hover:bg-selected",
        className
      )}
    >
      {mark && (
        <span
          className={cn("flex shrink-0 items-center", secondary != null && "self-start pt-1.5")}
        >
          {mark}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 truncate text-label font-medium text-foreground">
            {onSelect ? (
              // The button is the name; its hit area is stretched over the row,
              // whose other lines stay ordinary text for a screen reader.
              <button
                type="button"
                onClick={onSelect}
                aria-label={selectLabel}
                title={selectLabel}
                className={cn(
                  "min-h-0 min-w-0 max-w-full cursor-pointer truncate text-left align-bottom outline-none",
                  "after:absolute after:inset-0",
                  "focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-ink"
                )}
              >
                {primary}
              </button>
            ) : (
              primary
            )}
          </div>
          {badge}
        </div>
        {secondary != null && (
          <div className={cn(mono, "mt-0.5 truncate text-meta text-muted-foreground")}>
            {secondary}
          </div>
        )}
      </div>
      {meta != null && (
        // Above the stretched hit area, but only where it is a control itself.
        <div className="pointer-events-none relative flex shrink-0 items-center gap-1.5 text-right [&_:is(button,select,input,label,a)]:pointer-events-auto">
          {meta}
        </div>
      )}
    </div>
  );
}
