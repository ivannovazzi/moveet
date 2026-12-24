import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/Inputs";
import {
  SeriesTable,
  SmallMultiples,
  Sparkline,
  StatTile,
  type FacetSeries,
  type StatDelta,
} from "@/components/charts";
import { Chip, Eyebrow, LRow, SegTabs, Tag, mono, type SegTab } from "@/Dock/DockPanelKit";
import type { Fleet } from "@/types";
import type { AnalyticsHistoryMeta } from "@moveet/shared-types";
import type { AnalyticsSummary, FleetAnalytics } from "@/hooks/analyticsStore";
import {
  ANALYTICS_RANGES,
  describeAggregation,
  useAnalyticsSeries,
  type AnalyticsHistoryFetcher,
  type AnalyticsRange,
} from "@/hooks/useAnalytics";
import { count } from "@/lib/plural";
import { cn } from "@/lib/utils";
import client from "@/utils/client";
import {
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelLoadingState,
} from "./PanelPrimitives";

// ─── Formatting helpers ──────────────────────────────────────────────

function formatSpeed(speed: number): string {
  return speed.toFixed(1);
}

function formatDistance(km: number): string {
  if (km < 1) return km.toFixed(2);
  if (km < 100) return km.toFixed(1);
  return Math.round(km).toLocaleString();
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(0)}%`;
}

/** Axis-grade formatters: short enough for a 40px y gutter. */
const axisCount = (v: number) => Math.round(v).toLocaleString();
const axisSpeed = (v: number) => v.toFixed(1);
const axisDistance = (v: number) =>
  v >= 100_000
    ? `${(v / 1000).toFixed(1)}k`
    : v >= 10
      ? Math.round(v).toLocaleString()
      : v.toFixed(1);
/** A share is never more than all of it. */
const SHARE: [number, number] = [0, 1];
const NOT_NEGATIVE: [number, number] = [0, Number.POSITIVE_INFINITY];
const axisPercent = (v: number) => (v * 100).toFixed(0);

const RANGE_LABEL: Record<AnalyticsRange, string> = {
  live: "Live",
  "1h": "1h",
  "6h": "6h",
  "24h": "24h",
};

const RANGE_TABS: SegTab<AnalyticsRange>[] = ANALYTICS_RANGES.map((r) => ({
  value: r,
  label: RANGE_LABEL[r],
}));

/**
 * Why the plotted window is narrower than the one that was asked for.
 *
 * The simulator answers a limited query from the RECENT end, so whatever it
 * dropped is always older than the first point on the chart. Saying so beats
 * silently drawing a range that does not start where the tab claims it does.
 */
function truncationDetail(meta: AnalyticsHistoryMeta): string {
  const omitted = meta.omitted.toLocaleString();
  const start = meta.coveredFrom ? new Date(meta.coveredFrom).toLocaleString() : null;
  return [
    `The stored window holds more than this query could read: ${omitted} older samples were left out.`,
    start ? `The series starts at ${start} rather than at the start of the range.` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Change across the visible window, formatted with the measure's own unit. */
function windowDelta(
  values: number[],
  format: (v: number) => string,
  polarity: StatDelta["polarity"],
  since: string
): StatDelta | null {
  if (values.length < 2) return null;
  const change = values[values.length - 1] - values[0];
  const text = format(Math.abs(change));
  // What rounds to nothing is no change: "−0" in red is not a finding.
  return { value: /[1-9]/.test(text) ? change : 0, text, polarity, since };
}

// ─── Fleet row ───────────────────────────────────────────────────────

interface FleetCardProps {
  fleetId: string;
  /** Unknown for a fleet that was deleted while its samples are still shown. */
  fleet?: Fleet;
  history: FleetAnalytics[];
}

function FleetCard({ fleetId, fleet, history }: FleetCardProps) {
  const latest = history[history.length - 1];
  const speedHistory = useMemo(() => history.map((h) => h.avgSpeed), [history]);

  if (!latest) return null;

  return (
    <div data-testid={`fleet-${fleetId}`} className="border-t border-border-soft first:border-t-0">
      <LRow
        lead={
          <span
            className="size-2.5 rounded-full bg-status-idle"
            style={fleet && { backgroundColor: fleet.color }}
          />
        }
        primary={fleet?.name ?? fleetId}
        secondary={`${count(latest.vehicleCount, "vehicle")} · ${formatDistance(latest.totalDistance)} km`}
        meta={
          <>
            {speedHistory.length >= 2 && (
              <span className="flex w-24">
                <Sparkline data={speedHistory} height={24} />
              </span>
            )}
            <span className={cn(mono, "min-w-[4.5rem] text-label font-semibold text-foreground")}>
              {formatSpeed(latest.avgSpeed)}
              <span className="ml-1 text-micro font-normal text-muted-foreground">km/h</span>
            </span>
          </>
        }
      />
    </div>
  );
}

// ─── AnalyticsPanel ──────────────────────────────────────────────────

export interface AnalyticsPanelProps {
  summary: AnalyticsSummary | null;
  fleetHistory: Map<string, FleetAnalytics[]>;
  summaryHistory: AnalyticsSummary[];
  /** To name the fleets: the samples only carry their ids. */
  fleets?: Fleet[];
  /**
   * Persisted-history source. Defaults to `GET /analytics/history` on the
   * simulator; injected in tests and swappable if the series ever moves behind
   * a different endpoint.
   */
  fetchHistory?: AnalyticsHistoryFetcher;
}

export default function AnalyticsPanel({
  summary,
  fleetHistory,
  summaryHistory,
  fleets,
  fetchHistory,
}: AnalyticsPanelProps) {
  const [range, setRange] = useState<AnalyticsRange>("live");
  const [view, setView] = useState<"chart" | "table">("chart");

  const series = useAnalyticsSeries({
    range,
    summary,
    summaryHistory,
    fleetHistory,
    fetchHistory,
  });

  const handleReset = useCallback(() => {
    client.resetAnalytics();
  }, []);

  const { summaries, latest, status, bucket, truncated, meta } = series;

  // Live samples are on the simulated timeline; stored ones were filed by the
  // real time they were taken at, which is also what the ranges are counted in.
  const clock = series.source === "live" ? "simulated" : "real";
  const timestamps = useMemo(() => summaries.map((s) => s.timestamp), [summaries]);

  const columns = useMemo<{
    speed: number[];
    active: number[];
    distance: number[];
    efficiency: number[];
  }>(
    () => ({
      active: summaries.map((s) => s.activeVehicles),
      speed: summaries.map((s) => s.avgSpeed),
      distance: summaries.map((s) => s.totalDistanceTraveled),
      efficiency: summaries.map((s) => s.avgRouteEfficiency),
    }),
    [summaries]
  );

  /**
   * One facet per measure over the shared time axis. Four single-series plots
   * rather than one plot with four y scales — measures this different (a count,
   * a rate, a cumulative distance, a ratio) share no axis honestly.
   */
  const facets = useMemo<FacetSeries[]>(
    () => [
      {
        id: "active",
        label: "Active vehicles",
        unit: "veh",
        values: columns.active,
        format: axisCount,
        bounds: NOT_NEGATIVE,
        minSpan: 10,
        hint: describeAggregation("activeVehicles", bucket),
      },
      {
        id: "speed",
        label: "Avg speed",
        unit: "km/h",
        values: columns.speed,
        format: axisSpeed,
        bounds: NOT_NEGATIVE,
        minSpan: 5,
        hint: describeAggregation("avgSpeed", bucket),
      },
      {
        id: "distance",
        label: "Distance travelled",
        unit: "km",
        values: columns.distance,
        format: axisDistance,
        bounds: NOT_NEGATIVE,
        minSpan: 10,
        hint: describeAggregation("totalDistanceTraveled", bucket),
      },
      {
        id: "efficiency",
        label: "Route efficiency",
        unit: "%",
        values: columns.efficiency,
        format: axisPercent,
        bounds: SHARE,
        minSpan: 0.1,
        hint: describeAggregation("avgRouteEfficiency", bucket),
      },
    ],
    [columns, bucket]
  );

  const sinceLabel = range === "live" ? "over window" : `over ${RANGE_LABEL[range]}`;
  const fleetIds = useMemo(() => Array.from(series.fleetHistory.keys()), [series.fleetHistory]);

  const subtitle = latest
    ? `${latest.activeVehicles} of ${latest.totalVehicles} vehicles active`
    : undefined;

  return (
    <>
      <PanelHeader title="Analytics" subtitle={subtitle} />
      <PanelBody className="gap-4">
        {/* One filter row, above everything it scopes: the range drives the
            stats, the charts and the table alike. */}
        <div className="flex flex-col gap-2">
          <SegTabs
            tabs={RANGE_TABS}
            value={range}
            onChange={setRange}
            ariaLabel="Analytics time range"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="truncate text-meta text-muted-foreground"
                title={
                  bucket
                    ? `Aggregated server-side into ${bucket.label} buckets from ${bucket.sampleCount.toLocaleString()} stored samples. Rates and counts are bucket means; cumulative totals keep the last value in each bucket.`
                    : undefined
                }
              >
                {series.source === "live" ? "In-memory window" : "Stored history"}
                {summaries.length > 0 ? ` · ${count(summaries.length, "sample")}` : ""}
                {bucket ? ` · ${bucket.label} buckets` : ""}
                {series.source === "live" ? "" : " · real time"}
              </span>
              {truncated && meta ? (
                <span
                  className="shrink-0"
                  data-testid="analytics-truncated"
                  title={truncationDetail(meta)}
                >
                  <Tag tone="warn">Clipped</Tag>
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              <div className="flex gap-1" role="group" aria-label="Analytics view">
                {(["chart", "table"] as const).map((v) => (
                  <Chip
                    key={v}
                    className="capitalize"
                    pressed={view === v}
                    onClick={() => setView(v)}
                  >
                    {v}
                  </Chip>
                ))}
              </div>
              <Button size="xs" onClick={handleReset} type="button">
                Reset
              </Button>
            </div>
          </div>
        </div>

        {status === "error" ? (
          <PanelErrorState>{series.message ?? "Could not load analytics history."}</PanelErrorState>
        ) : null}

        {status === "unavailable" ? (
          <PanelEmptyState>
            {series.message} Switch to <strong className="font-medium">Live</strong> to read the
            in-memory window instead.
          </PanelEmptyState>
        ) : null}

        {status === "loading" ? (
          <PanelLoadingState>{series.message ?? "Loading analytics…"}</PanelLoadingState>
        ) : null}

        {latest ? (
          <div className="-mx-4 grid grid-cols-2 border-y border-border-soft [&>*:nth-child(even)]:border-l [&>*:nth-child(n+3)]:border-t [&>*]:border-border-soft">
            <StatTile
              label="Vehicles"
              value={latest.activeVehicles.toLocaleString()}
              unit={`/ ${latest.totalVehicles.toLocaleString()}`}
              delta={windowDelta(columns.active, axisCount, "neutral", sinceLabel)}
            />
            <StatTile
              label="Avg speed"
              value={formatSpeed(latest.avgSpeed)}
              unit="km/h"
              delta={windowDelta(columns.speed, axisSpeed, "up-is-good", sinceLabel)}
            />
            <StatTile
              label="Distance"
              value={formatDistance(latest.totalDistanceTraveled)}
              unit="km"
              delta={windowDelta(columns.distance, axisDistance, "neutral", sinceLabel)}
            />
            <StatTile
              label="Efficiency"
              value={formatPercent(latest.avgRouteEfficiency)}
              delta={windowDelta(
                columns.efficiency,
                (v) => `${axisPercent(v)} pp`,
                "up-is-good",
                sinceLabel
              )}
            />
          </div>
        ) : null}

        {status === "collecting" ? <PanelEmptyState>{series.message}</PanelEmptyState> : null}

        {status === "ready" && view === "chart" ? (
          <SmallMultiples
            title="Fleet over time"
            timestamps={timestamps}
            series={facets}
            clock={clock}
          />
        ) : null}

        {status === "ready" && view === "table" ? (
          <section>
            <Eyebrow className="mb-1">Fleet over time</Eyebrow>
            <SeriesTable
              timestamps={timestamps}
              series={facets}
              clock={clock}
              caption="Fleet analytics samples over the selected range"
            />
          </section>
        ) : null}

        {fleetIds.length > 0 && (
          <div>
            <Eyebrow className="mb-1">Fleets</Eyebrow>
            <div className="-mx-4 flex flex-col">
              {fleetIds.map((id) => (
                <FleetCard
                  key={id}
                  fleetId={id}
                  fleet={fleets?.find((fleet) => fleet.id === id)}
                  history={series.fleetHistory.get(id) ?? []}
                />
              ))}
            </div>
          </div>
        )}
      </PanelBody>
    </>
  );
}
