import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Button, SquaredButton } from "@/components/Inputs";
import { Input } from "@/components/ui/input";
import { Eyebrow, LList, LRow, mono } from "@/Dock/DockPanelKit";
import { PanelEmptyState, PanelErrorState, PanelLoadingState } from "./PanelPrimitives";
import { FlagIcon } from "@/components/Icons";
import { VEHICLE_TYPES } from "@/lib/conditions";
import type { StartPointDraft, UseStartPoints } from "@/hooks/useStartPoints";
import type { MapPickPurpose } from "@/hooks/useMapPick";
import type { Position, VehicleType } from "@/types";

export interface StartPointsPanelProps {
  startPoints: UseStartPoints;
  /** The map pick, shared with the vehicle card's Relocate. */
  pick: {
    purpose: MapPickPurpose | null;
    start: (purpose: MapPickPurpose) => void;
    cancel: () => void;
  };
  vehicles: { id: string; name: string }[];
}

type PointTarget = "all" | "types" | "vehicles";

function pointTarget(point: StartPointDraft): PointTarget {
  if (point.vehicleIds?.length) return "vehicles";
  if (point.vehicleTypes?.length) return "types";
  return "all";
}

function formatPosition([lat, lng]: Position): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function describePoint(point: StartPointDraft, names: ReadonlyMap<string, string>): string {
  if (point.vehicleIds?.length) {
    return point.vehicleIds.length <= 2
      ? point.vehicleIds.map((id) => names.get(id) ?? id).join(", ")
      : `${point.vehicleIds.length} vehicles`;
  }
  if (point.vehicleTypes?.length) return point.vehicleTypes.join(", ");
  return "All vehicles";
}

function numberOrUndefined(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

const chipClass = (pressed: boolean) =>
  cn(
    "rounded-md px-2 py-[3px] text-micro font-medium",
    "transition-[color,background-color] duration-fast ease-standard",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    pressed
      ? "bg-foreground/[0.06] text-foreground shadow-[inset_0_0_0_1px_var(--color-border-soft)]"
      : "text-muted-foreground hover:bg-foreground/[0.035] hover:text-foreground"
  );

const linkClass =
  "text-micro text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";

/**
 * Where vehicles enter the map. Points are placed and moved by clicking the
 * map, tuned here, and saved together: the simulator replaces the whole list,
 * and a save applies from the next reset (or scenario spawn), not to vehicles
 * already driving. Moving one of those is the vehicle card's Relocate.
 */
export default function StartPointsPanel({ startPoints, pick, vehicles }: StartPointsPanelProps) {
  const { draft, selectedKey, dirty, loading, saving, error } = startPoints;
  const names = useMemo(() => new Map(vehicles.map((v) => [v.id, v.name])), [vehicles]);

  if (loading && draft.length === 0 && !error) {
    return <PanelLoadingState>Reading start points…</PanelLoadingState>;
  }

  const adding = pick.purpose?.kind === "start-point";

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-2 px-[15px] pb-3 pt-1">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow>
            Start points <span className={cn(mono, "text-muted-foreground")}>{draft.length}</span>
          </Eyebrow>
          {adding ? (
            <Button variant="outline" size="sm" onClick={pick.cancel}>
              Cancel
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              onClick={() => pick.start({ kind: "start-point" })}
              title="Click the map where vehicles should start"
            >
              Add on map
            </Button>
          )}
        </div>
        {adding && (
          <p
            className="rounded-md border border-accent/35 bg-accent/[0.07] px-2.5 py-1.5 text-meta text-foreground"
            role="status"
          >
            Click the map to place the start point. Esc cancels.
          </p>
        )}
      </div>

      {error ? (
        <div className="px-[15px] pb-2">
          <PanelErrorState>{error}</PanelErrorState>
        </div>
      ) : null}

      {draft.length === 0 ? (
        <div className="px-[15px] pb-3">
          <PanelEmptyState icon={<FlagIcon />}>
            No start points: vehicles spawn at random. Add one on the map.
          </PanelEmptyState>
        </div>
      ) : (
        <LList className="px-2 pb-2.5 pt-0">
          {draft.map((point, index) => {
            const selected = point.key === selectedKey;
            return (
              <div
                key={point.key}
                className={cn(
                  "flex flex-col rounded-md transition-colors duration-fast ease-standard",
                  selected && "bg-foreground/[0.04]"
                )}
              >
                <LRow
                  tone={selected ? "accent" : "idle"}
                  primary={
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn(mono, "text-muted-foreground")}>{index + 1}</span>
                      {describePoint(point, names)}
                    </span>
                  }
                  secondary={`${formatPosition(point.position)} · ±${point.spreadMeters ?? 0}m${
                    point.heading !== undefined ? ` · ${Math.round(point.heading)}°` : ""
                  }${point.destination ? " · → destination" : ""}`}
                  meta={
                    <button
                      type="button"
                      aria-expanded={selected}
                      aria-label={`${selected ? "Close" : "Edit"} start point ${index + 1}`}
                      onClick={() => startPoints.select(selected ? null : point.key)}
                      className={linkClass}
                    >
                      {selected ? "Done" : "Edit"}
                    </button>
                  }
                />
                {selected && (
                  <StartPointEditor
                    point={point}
                    vehicles={vehicles}
                    names={names}
                    onChange={(patch) => startPoints.update(point.key, patch)}
                    onRemove={() => startPoints.remove(point.key)}
                    onMove={() => pick.start({ kind: "start-point-move", key: point.key })}
                    onPickDestination={() =>
                      pick.start({ kind: "start-destination", key: point.key })
                    }
                  />
                )}
              </div>
            );
          })}
        </LList>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-border-soft px-[15px] py-2.5">
        <span className="text-micro text-muted-foreground/70">
          {dirty ? "Unsaved changes" : "Applies from the next reset"}
        </span>
        <div className="flex gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={startPoints.revert}
            isDisabled={!dirty || saving}
          >
            Revert
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => void startPoints.save()}
            isDisabled={!dirty || saving}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function StartPointEditor({
  point,
  vehicles,
  names,
  onChange,
  onRemove,
  onMove,
  onPickDestination,
}: {
  point: StartPointDraft;
  vehicles: { id: string; name: string }[];
  names: ReadonlyMap<string, string>;
  onChange: (patch: Partial<StartPointDraft>) => void;
  onRemove: () => void;
  onMove: () => void;
  onPickDestination: () => void;
}) {
  const target = pointTarget(point);
  const setTarget = (next: PointTarget) => {
    if (next === target) return;
    onChange({
      all: next === "all" ? true : undefined,
      vehicleTypes: next === "types" ? ["car"] : undefined,
      vehicleIds: next === "vehicles" && vehicles[0] ? [vehicles[0].id] : undefined,
    });
  };
  const available = vehicles.filter((v) => !point.vehicleIds?.includes(v.id));

  return (
    <div
      className="flex flex-col gap-2 px-3 pb-3 pt-1.5"
      role="group"
      aria-label="Edit start point"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-micro text-muted-foreground">For</span>
        <div className="flex gap-0.5" role="group" aria-label="Start point target">
          {(["all", "types", "vehicles"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={target === t}
              onClick={() => setTarget(t)}
              className={chipClass(target === t)}
            >
              {t === "all" ? "All" : t === "types" ? "Types" : "Vehicles"}
            </button>
          ))}
        </div>
      </div>

      {target === "types" && (
        <div className="flex flex-wrap gap-1">
          {VEHICLE_TYPES.map((type: VehicleType) => {
            const on = point.vehicleTypes?.includes(type) ?? false;
            return (
              <button
                key={type}
                type="button"
                aria-pressed={on}
                className={chipClass(on)}
                onClick={() => {
                  const next = on
                    ? (point.vehicleTypes ?? []).filter((t) => t !== type)
                    : [...(point.vehicleTypes ?? []), type];
                  // An empty selector list is invalid; keep at least one.
                  if (next.length > 0) onChange({ vehicleTypes: next });
                }}
              >
                {type}
              </button>
            );
          })}
        </div>
      )}

      {target === "vehicles" && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-1">
            {(point.vehicleIds ?? []).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed
                title="Remove"
                className={chipClass(true)}
                onClick={() => {
                  const next = (point.vehicleIds ?? []).filter((x) => x !== id);
                  if (next.length > 0) onChange({ vehicleIds: next });
                }}
              >
                {names.get(id) ?? id} ×
              </button>
            ))}
          </div>
          {available.length > 0 && (
            <select
              value=""
              aria-label="Add vehicle to start point"
              onChange={(e) => {
                if (e.target.value) {
                  onChange({ vehicleIds: [...(point.vehicleIds ?? []), e.target.value] });
                }
              }}
              className="h-7 rounded-md border border-border bg-transparent px-1.5 text-meta text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">Add vehicle…</option>
              {available.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
          <span title="Matched vehicles scatter up to this far before snapping to a road">
            Spread (m)
          </span>
          <Input
            type="number"
            min={0}
            max={50000}
            value={point.spreadMeters ?? ""}
            placeholder="0"
            aria-label="Spread radius in metres"
            onChange={(e) => onChange({ spreadMeters: numberOrUndefined(e.target.value) })}
            className={cn(mono, "h-7 w-20 text-meta")}
          />
        </label>
        <label className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
          <span title="Takes the road leaving the node closest to this bearing">Heading (°)</span>
          <Input
            type="number"
            min={0}
            max={360}
            value={point.heading ?? ""}
            placeholder="any"
            aria-label="Heading in degrees"
            onChange={(e) => onChange({ heading: numberOrUndefined(e.target.value) })}
            className={cn(mono, "h-7 w-16 text-meta")}
          />
        </label>
      </div>

      <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
        <span>Position</span>
        <span className="flex items-center gap-2">
          <span className={mono}>{formatPosition(point.position)}</span>
          <button type="button" className={linkClass} onClick={onMove}>
            Move on map
          </button>
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
        <span>Destination</span>
        <span className="flex items-center gap-2">
          <span className={mono}>
            {point.destination ? formatPosition(point.destination) : "random"}
          </span>
          <button type="button" className={linkClass} onClick={onPickDestination}>
            {point.destination ? "Change" : "Set on map"}
          </button>
          {point.destination && (
            <button
              type="button"
              className={linkClass}
              onClick={() => onChange({ destination: undefined })}
            >
              Clear
            </button>
          )}
        </span>
      </div>

      <div className="flex justify-end">
        <SquaredButton
          icon={<span aria-hidden="true">×</span>}
          variant="ghost"
          tone="danger"
          aria-label="Remove start point"
          title="Remove this start point"
          onClick={onRemove}
        />
      </div>
    </div>
  );
}
