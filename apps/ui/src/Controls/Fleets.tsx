import { Fragment, useState, useCallback, useMemo } from "react";
import { count } from "@/lib/plural";
import { cn } from "@/lib/utils";
import type { Fleet, Vehicle } from "@/types";
import { SquaredButton } from "@/components/Inputs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CloseIcon, LayersIcon, PlusIcon, TrashIcon } from "@/components/Icons";
import {
  CreateButton,
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelToolbar,
} from "./PanelPrimitives";
import { Chip, LList, LRow, Tag, mono } from "@/Dock/DockPanelKit";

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
        <PanelToolbar
          summary={
            fleets.length === 0
              ? `${count(unassigned.length, "vehicle")} in no fleet`
              : `${count(fleets.length, "fleet")}, ${count(unassigned.length, "vehicle")} in none`
          }
        >
          {fleets.length < 10 ? (
            <CreateButton onClick={() => setIsAdding(true)}>New fleet</CreateButton>
          ) : null}
        </PanelToolbar>
        {isAdding ? (
          <Input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (!newName.trim()) setIsAdding(false);
            }}
            placeholder="Name, then Enter"
            aria-label="New fleet name"
            autoFocus
          />
        ) : null}
        {fleets.length === 0 && !isAdding && !error ? (
          <PanelEmptyState icon={<LayersIcon />} title="No fleets defined">
            Group vehicles into a fleet to colour them, filter them and compare how they do.
          </PanelEmptyState>
        ) : null}

        <LList className={cn(!isAdding && !error && "-mt-3")}>
          {fleets.map((fleet) => {
            const isExpanded = expandedFleetId === fleet.id;
            const memberVehicles = vehicles.filter((v) => fleet.vehicleIds.includes(v.id));

            return (
              <Fragment key={fleet.id}>
                <LRow
                  className={cn("hover:bg-hover", isExpanded && "bg-hover")}
                  lead={
                    <span
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: fleet.color }}
                    />
                  }
                  primary={
                    <button
                      type="button"
                      className={cn(
                        "block w-full truncate text-left outline-none after:absolute after:inset-0",
                        "focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-ink"
                      )}
                      onClick={() => toggleExpanded(fleet.id)}
                      aria-expanded={isExpanded}
                      aria-label={`${fleet.name}, ${count(fleet.vehicleIds.length, "vehicle")}`}
                    >
                      {fleet.name}
                    </button>
                  }
                  meta={
                    <>
                      <span className={cn(mono, "text-meta text-muted-foreground")}>
                        {fleet.vehicleIds.length}
                      </span>
                      {fleet.source === "external" ? (
                        <Tag tone="idle">External</Tag>
                      ) : (
                        <SquaredButton
                          className="flex-shrink-0"
                          icon={<TrashIcon />}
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
                  <div className="flex flex-col gap-3 border-t border-border-soft bg-foreground/[0.03] px-4 py-3">
                    {memberVehicles.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        <span className="pb-1 text-meta font-medium text-muted-foreground">
                          Assigned
                        </span>
                        {memberVehicles.map((v) => (
                          <div
                            key={v.id}
                            className="flex items-center justify-between rounded-sm px-2 py-1 transition-colors duration-fast ease-standard hover:bg-hover"
                          >
                            <span className="min-w-0 truncate text-label text-foreground">
                              {v.name}
                            </span>
                            <button
                              type="button"
                              className="flex size-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-status-error/10 hover:text-status-error focus-ring"
                              onClick={() => onUnassignVehicle(fleet.id, v.id)}
                              aria-label={`Remove ${v.name}`}
                              title={`Remove ${v.name} from fleet`}
                            >
                              <CloseIcon className="size-3.5" />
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
      <span className="text-meta font-medium text-muted-foreground">Add vehicles</span>
      {candidates.length > 6 ? (
        <Input
          type="text"
          className="h-7"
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
          <div className="flex items-center justify-between gap-2">
            <label className="flex min-w-0 cursor-pointer items-center gap-2 text-meta text-muted-foreground">
              <input
                type="checkbox"
                className="size-3.5"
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
              disabled={chosen.length === 0}
              onClick={() => void add(chosen)}
            >
              {chosen.length === 0 ? "Add ticked" : `Add ${count(chosen.length, "vehicle")}`}
            </Button>
          </div>
          <div className="flex max-h-80 flex-col overflow-y-auto">
            {matches.slice(0, MAX_ROWS).map((v) => (
              <div
                key={v.id}
                className="flex shrink-0 items-center justify-between -mx-2 rounded-md px-2 py-0.5 transition-colors duration-fast ease-standard hover:bg-hover"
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
                  className="flex size-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-press hover:text-foreground focus-ring"
                  onClick={() => void onAdd([v.id])}
                  aria-label={`Add ${v.name}`}
                  title={`Add ${v.name} to fleet`}
                >
                  <PlusIcon className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
          {matches.length > MAX_ROWS ? (
            <p className="px-2 text-meta text-muted-foreground">
              {`Showing ${MAX_ROWS} of ${matches.length}. Filter to see the rest.`}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
