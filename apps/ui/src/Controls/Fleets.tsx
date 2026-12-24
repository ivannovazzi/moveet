import { Fragment, useState, useCallback, useMemo } from "react";
import { count } from "@/lib/plural";
import { cn } from "@/lib/utils";
import type { Fleet, Vehicle } from "@/types";
import { Button, SquaredButton } from "@/components/Inputs";
import { Input } from "@/components/ui/input";
import { LayersIcon } from "@/components/Icons";
import {
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
} from "./PanelPrimitives";
import { Chip, LList, LRow, Tag, mono } from "@/Dock/DockPanelKit";

// App focus-ring recipe for the custom (non-primitive) buttons in this panel.
const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-transparent";

interface FleetsProps {
  fleets: Fleet[];
  vehicles: Vehicle[];
  onCreateFleet: (name: string) => Promise<void>;
  onDeleteFleet: (id: string) => Promise<void>;
  onAssignVehicle: (fleetId: string, vehicleIds: string[]) => Promise<void>;
  onUnassignVehicle: (fleetId: string, vehicleId: string) => Promise<void>;
  error?: string | null;
}

export default function Fleets({
  fleets,
  vehicles,
  onCreateFleet,
  onDeleteFleet,
  onAssignVehicle,
  onUnassignVehicle,
  error,
}: FleetsProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [expandedFleetId, setExpandedFleetId] = useState<string | null>(null);

  const unassigned = useMemo(() => {
    const assigned = new Set(fleets.flatMap((fleet) => fleet.vehicleIds));
    return vehicles.filter((v) => !assigned.has(v.id));
  }, [fleets, vehicles]);

  const handleSubmit = useCallback(async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    await onCreateFleet(trimmed);
    setNewName("");
    setIsAdding(false);
  }, [newName, onCreateFleet]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") handleSubmit();
      if (e.key === "Escape") {
        setIsAdding(false);
        setNewName("");
      }
    },
    [handleSubmit]
  );

  const toggleExpanded = useCallback((fleetId: string) => {
    setExpandedFleetId((prev) => (prev === fleetId ? null : fleetId));
  }, []);

  return (
    <>
      <PanelHeader
        title="Fleets"
        subtitle={
          fleets.length === 0
            ? "Organize vehicles into reusable groups."
            : `${count(fleets.length, "fleet group")} available`
        }
        badge={<PanelBadge>{fleets.length}</PanelBadge>}
      />

      <PanelBody className="gap-3">
        {error ? <PanelErrorState>{error}</PanelErrorState> : null}
        {fleets.length < 10 ? (
          <div className="flex justify-end">
            <Button size="sm" variant="default" onClick={() => setIsAdding(true)} type="button">
              + New
            </Button>
          </div>
        ) : null}
        {fleets.length === 0 && !isAdding && !error ? (
          <PanelEmptyState icon={<LayersIcon />}>No fleets defined</PanelEmptyState>
        ) : null}

        <LList className="px-0">
          {fleets.map((fleet) => {
            const isExpanded = expandedFleetId === fleet.id;
            const memberVehicles = vehicles.filter((v) => fleet.vehicleIds.includes(v.id));

            return (
              <Fragment key={fleet.id}>
                <LRow
                  tone="idle"
                  className={cn(isExpanded && "bg-foreground/[0.035]")}
                  primary={
                    <button
                      type="button"
                      className={cn(
                        "flex w-full items-center gap-2 rounded-sm text-left",
                        FOCUS_RING
                      )}
                      onClick={() => toggleExpanded(fleet.id)}
                      aria-expanded={isExpanded}
                      aria-label={`${fleet.name}, ${count(fleet.vehicleIds.length, "vehicle")}`}
                    >
                      <span
                        className="size-2 flex-shrink-0 rounded-full"
                        style={{ backgroundColor: fleet.color }}
                      />
                      <span className="min-w-0 flex-1 truncate">{fleet.name}</span>
                    </button>
                  }
                  meta={
                    <>
                      <span className={cn(mono, "text-meta text-muted-foreground")}>
                        {fleet.vehicleIds.length}
                      </span>
                      {fleet.source === "external" ? (
                        <Tag tone="idle">ext</Tag>
                      ) : (
                        <SquaredButton
                          className="flex-shrink-0"
                          icon={<span aria-hidden="true">&times;</span>}
                          variant="ghost"
                          tone="danger"
                          aria-label={`Delete fleet ${fleet.name}`}
                          title={`Delete fleet ${fleet.name}`}
                          onClick={() => onDeleteFleet(fleet.id)}
                        />
                      )}
                    </>
                  }
                />

                {isExpanded ? (
                  <div className="flex flex-col gap-3 border-t border-border-soft px-2 py-2.5">
                    {memberVehicles.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        <span className="pb-1 text-micro font-medium uppercase tracking-wide text-muted-foreground">
                          Assigned
                        </span>
                        {memberVehicles.map((v) => (
                          <div
                            key={v.id}
                            className="flex items-center justify-between rounded-sm px-2 py-1 transition-colors duration-fast ease-standard hover:bg-foreground/[0.06]"
                          >
                            <span className="min-w-0 truncate text-label text-foreground">
                              {v.name}
                            </span>
                            <button
                              type="button"
                              className={cn(
                                "flex size-[22px] flex-shrink-0 items-center justify-center rounded-sm border border-transparent text-muted-foreground transition-colors duration-fast ease-standard hover:border-status-error/30 hover:bg-status-error/10 hover:text-status-error",
                                FOCUS_RING
                              )}
                              onClick={() => onUnassignVehicle(fleet.id, v.id)}
                              aria-label={`Remove ${v.name}`}
                              title={`Remove ${v.name} from fleet`}
                            >
                              &minus;
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <AddVehicles
                      candidates={unassigned}
                      onAdd={(ids) => onAssignVehicle(fleet.id, ids)}
                    />
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </LList>

        {isAdding ? (
          <Input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (!newName.trim()) setIsAdding(false);
            }}
            placeholder="Fleet name..."
            aria-label="New fleet name"
            autoFocus
          />
        ) : null}
      </PanelBody>
    </>
  );
}

/** Rows drawn at once. Ticking all of them still covers every match. */
const MAX_ROWS = 200;

/**
 * The vehicles that are in no fleet, to add one by one or many at a time:
 * filter by name or type, tick some or all, add them in one request.
 */
function AddVehicles({
  candidates,
  onAdd,
}: {
  candidates: Vehicle[];
  onAdd: (ids: string[]) => Promise<void>;
}) {
  const [filter, setFilter] = useState("");
  const [type, setType] = useState<Vehicle["type"] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());

  const types = useMemo(() => {
    const counts = new Map<Vehicle["type"], number>();
    for (const v of candidates) counts.set(v.type, (counts.get(v.type) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [candidates]);

  const query = filter.trim().toLowerCase();
  const matches = candidates.filter(
    (v) => (!type || v.type === type) && (!query || v.name.toLowerCase().includes(query))
  );
  // Only what is listed is ever added: a tick the filter has hidden, or a
  // vehicle another client took, would otherwise come along unseen.
  const chosen = matches.filter((v) => ticked.has(v.id)).map((v) => v.id);

  const toggle = (id: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const add = async (ids: string[]) => {
    await onAdd(ids);
    setTicked(new Set());
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-micro font-medium uppercase tracking-wide text-muted-foreground">
        Add vehicles
      </span>
      {candidates.length > 6 ? (
        <Input
          type="text"
          className="h-8 text-sm"
          placeholder="Filter vehicles..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter unassigned vehicles"
        />
      ) : null}
      {types.length > 1 ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Vehicle type">
          {types.map(([name, n]) => (
            <Chip
              key={name}
              pressed={type === name}
              onClick={() => setType(type === name ? null : name)}
            >
              {name} <span className={mono}>{n}</span>
            </Chip>
          ))}
        </div>
      ) : null}
      {matches.length === 0 ? (
        <span className="py-2 text-label text-muted-foreground">
          {candidates.length > 0 ? "No matches" : "All vehicles assigned"}
        </span>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 px-2">
            <label className="flex min-w-0 cursor-pointer items-center gap-2 text-meta text-muted-foreground">
              <input
                type="checkbox"
                className="size-3.5 accent-accent"
                checked={chosen.length === matches.length}
                ref={(el) => {
                  if (el) el.indeterminate = chosen.length > 0 && chosen.length < matches.length;
                }}
                onChange={(e) =>
                  setTicked(new Set(e.target.checked ? matches.map((v) => v.id) : []))
                }
              />
              Select all {matches.length}
            </label>
            <Button
              size="sm"
              variant="default"
              isDisabled={chosen.length === 0}
              onClick={() => void add(chosen)}
            >
              {chosen.length === 0 ? "Add ticked" : `Add ${count(chosen.length, "vehicle")}`}
            </Button>
          </div>
          <div className="flex max-h-80 flex-col overflow-y-auto">
            {matches.slice(0, MAX_ROWS).map((v) => (
              <div
                key={v.id}
                className="flex shrink-0 items-center justify-between rounded-sm px-2 py-0.5 transition-colors duration-fast ease-standard hover:bg-foreground/[0.06]"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-3.5 shrink-0 accent-accent"
                    checked={ticked.has(v.id)}
                    onChange={() => toggle(v.id)}
                  />
                  <span className="min-w-0 truncate text-label text-foreground">{v.name}</span>
                </label>
                <button
                  type="button"
                  className={cn(
                    "flex size-[22px] flex-shrink-0 items-center justify-center rounded-sm border border-transparent text-muted-foreground transition-colors duration-fast ease-standard hover:border-status-ok/30 hover:bg-status-ok/10 hover:text-status-ok",
                    FOCUS_RING
                  )}
                  onClick={() => void onAdd([v.id])}
                  aria-label={`Add ${v.name}`}
                  title={`Add ${v.name} to fleet`}
                >
                  +
                </button>
              </div>
            ))}
          </div>
          {matches.length > MAX_ROWS ? (
            <p className="px-2 text-micro text-muted-foreground">
              {`Showing ${MAX_ROWS} of ${matches.length}. Filter to see the rest.`}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
