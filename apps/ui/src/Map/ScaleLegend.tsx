/**
 * Scale legend for a **sequential magnitude overlay** (one hue, light to dark
 * / transparent to opaque), as opposed to the identity legends next to it
 * (`FleetLegend`, the rail's `VehicleTypeKey`) which are categorical swatch
 * lists.
 *
 * The distinction is deliberate and is the whole reason this is a separate
 * component: a categorical legend is a *list of things* and gets one labelled
 * row per entry, while a magnitude legend is *one axis* and must read as a
 * continuous bar with ticks at its ends. Rendering binned magnitude as a
 * column of labelled chips would tell the reader the colours are categories.
 *
 * The steps are therefore contiguous (no inter-swatch gap, single rounded
 * outer edge) even though the underlying encoding is quantized: the reader
 * sees one ordered ramp, and the exact bin boundaries stay available in the
 * screen-reader table below it.
 *
 * ## Reuse
 *
 * Nothing here knows about vehicles. Any overlay that encodes magnitude with a
 * colour ramp (heat zones, the traffic overlay) can render this by passing the
 * *same* colour array it hands its deck.gl layer plus the domain that layer is
 * currently quantizing over. See `quantizeBreaks` for the mapping contract.
 */
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { LEGEND_CARD, LEGEND_SUBTITLE, LegendTitle } from "./LegendCard";

/** `[r, g, b]` or `[r, g, b, a]`, 0-255 — deck.gl's colour array shape. */
export type LegendColor = readonly number[];

/**
 * Boundary values of a `colorScaleType: "quantize"` ramp.
 *
 * deck.gl quantizes by normalising each bin value into `[0, 1]` across the
 * domain and sampling a `steps`-wide colour texture with *nearest* filtering,
 * so colour `i` covers `[min + i·w, min + (i+1)·w)` where `w = (max-min)/steps`
 * (the top value falls in the last step). Returns `steps + 1` numbers.
 */
export function quantizeBreaks(domain: readonly [number, number], steps: number): number[] {
  const [min, max] = domain;
  const width = (max - min) / steps;
  const breaks: number[] = [];
  for (let i = 0; i <= steps; i++) breaks.push(min + i * width);
  return breaks;
}

/** Counts are whole numbers; group thousands so a busy city stays readable. */
function defaultFormat(value: number): string {
  return Math.round(value).toLocaleString();
}

function toCss([r, g, b, a]: LegendColor): string {
  return `rgba(${r}, ${g}, ${b}, ${(a ?? 255) / 255})`;
}

/**
 * The steps in words. Where the numbers are named bands ("Jammed", "Slow"),
 * several steps can lie in one, so neighbours that would read the same are said
 * once, and a step within a band is not a range.
 */
function describeSteps(breaks: number[], formatValue: (value: number) => string): string[] {
  const total = breaks.length - 1;
  const groups: { first: number; last: number; text: string }[] = [];
  for (let step = 1; step <= total; step++) {
    const from = formatValue(breaks[step - 1]);
    const to = formatValue(breaks[step]);
    const text = from === to ? from : `${from} to ${to}`;
    const previous = groups[groups.length - 1];
    if (previous?.text === text) previous.last = step;
    else groups.push({ first: step, last: step, text });
  }
  return groups.map(({ first, last, text }) =>
    first === last
      ? `Step ${first} of ${total}: ${text}`
      : `Steps ${first} to ${last} of ${total}: ${text}`
  );
}

export interface ScaleLegendProps {
  /** What the ramp measures, e.g. "Vehicles per hexagon". */
  title: string;
  /** Optional qualifier under the title, e.g. the bin size. */
  subtitle?: string;
  /**
   * The exact colour array the layer was given. Pass the same reference, not a
   * copy built from the same token, so the legend cannot drift from the map.
   */
  colorRange: readonly LegendColor[];
  /**
   * `[min, max]` the layer is currently quantizing over, or `null` while the
   * first aggregation pass is still in flight. Must come from the layer, never
   * from a parallel calculation.
   */
  domain: readonly [number, number] | null;
  formatValue?: (value: number) => string;
  /** What the two ends mean, in words, for a ramp that has no numbers. */
  ends?: readonly [string, string];
  icon?: LucideIcon;
  /** Distinguishes multiple legends in the DOM once overlays start sharing this. */
  testId?: string;
}

export default function ScaleLegend({
  title,
  subtitle,
  colorRange,
  domain,
  formatValue = defaultFormat,
  ends,
  icon,
  testId = "scale-legend",
}: ScaleLegendProps) {
  const breaks = domain ? quantizeBreaks(domain, colorRange.length) : null;

  return (
    <div
      role="figure"
      aria-label={title}
      data-testid={testId}
      className={cn(
        // Non-interactive: a continuous scale has nothing to toggle, and the
        // map must stay draggable under it. Placement belongs to the
        // `LegendStack` this renders into, not here.
        "pointer-events-none animate-fade-up",
        LEGEND_CARD,
        "legend-line:flex legend-line:items-center legend-line:gap-1.5"
      )}
    >
      <LegendTitle icon={icon}>{title}</LegendTitle>
      {subtitle && <div className={cn(LEGEND_SUBTITLE, "truncate")}>{subtitle}</div>}

      {/*
        Solid track behind the swatches: the ramp encodes magnitude partly in
        alpha, and without a fixed backdrop the low steps would composite
        against the panel instead of against nothing.
      */}
      <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-background legend-line:order-2 legend-line:mt-0 legend-line:w-16 legend-line:shrink-0">
        {colorRange.map((color, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: ramp steps are positional by definition
            key={i}
            data-testid={`${testId}-step`}
            aria-hidden="true"
            className="h-full flex-1"
            style={{ backgroundColor: toCss(color) }}
          />
        ))}
      </div>

      {/*
        With no domain there is no table either, so the figure would otherwise
        be announced as a title and nothing else. Say what the bar is instead.
      */}
      {!breaks && (
        <span className="sr-only" data-testid={`${testId}-ramp-note`}>
          Colour ramp, low to high
        </span>
      )}

      {/*
        No domain, no numbers. A ramp with placeholder ends reads as "the
        scale is loading"; some overlays (the heatmap's smoothed density
        field) simply have no countable domain, and dashes there would be
        furniture promising a number that is never coming. Such a ramp says in
        words which end is which.
      */}
      {!breaks && ends && (
        <div
          aria-hidden="true"
          className="mt-1 flex items-baseline justify-between text-micro text-muted-foreground legend-line:contents"
        >
          <span className="legend-line:order-1">{ends[0]}</span>
          <span className="legend-line:order-3">{ends[1]}</span>
        </div>
      )}
      {breaks && (
        <div className="mt-1 flex items-baseline justify-between text-micro tabular-nums text-muted-foreground legend-line:contents">
          <span className="legend-line:order-1" data-testid={`${testId}-min`}>
            {formatValue(breaks[0])}
          </span>
          <span className="legend-line:order-3" data-testid={`${testId}-max`}>
            {formatValue(breaks[breaks.length - 1])}
          </span>
        </div>
      )}

      {/*
        The exact binning, for screen readers and as the "table view" every
        chart owes its reader. Visually it would be six lines of numbers in a
        164px panel, which is why it is hidden rather than drawn.
      */}
      {breaks && (
        <ul className="sr-only" data-testid={`${testId}-table`}>
          {describeSteps(breaks, formatValue).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
