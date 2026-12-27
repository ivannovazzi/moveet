import { useEffect, useRef, useState } from "react";
import type { MapMeta, MapSource } from "@moveet/shared-types";
import { Button } from "@/components/ui/button";
import { TrashIcon } from "@/components/Icons";
import {
  CreateButton,
  PanelEmptyState,
  PanelErrorState,
  PanelLoadingState,
  PanelToolbar,
} from "@/Controls/PanelPrimitives";
import { Eyebrow, ROW, Tag, mono } from "@/Dock/DockPanelKit";
import { useModeEntry } from "@/data/ModeEntryContext";
import { count } from "@/lib/plural";
import { cn } from "@/lib/utils";
import { bboxSpanKm, formatBytes, formatCentre } from "./bbox";
import { MapJobs } from "./MapJobs";
import {
  activate,
  addLand,
  cancelJob,
  dismissWarning,
  isJobActive,
  refreshLibrary,
  remove,
  useMapsState,
  type MapsState,
} from "./mapsStore";
import NewMapDialog from "./NewMapDialog";

function sourceText(source: MapSource | undefined): string | null {
  switch (source?.type) {
    case "geofabrik":
      return `Geofabrik ${source.path}`;
    case "preset":
      return `Preset ${source.name}`;
    case "import":
      return "Imported";
    case "bundled":
      return "Bundled";
    default:
      return null;
  }
}

/** Without its extract and area on record the server cannot tell what to fetch. */
function landMissing({ hasLand, source }: MapMeta): boolean {
  const known = source?.type === "preset" || (source?.type === "geofabrik" && !!source.bbox);
  return hasLand === false && known;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function mapBytes(map: MapMeta): number {
  return (map.sizes?.networkBytes ?? 0) + (map.sizes?.buildingsBytes ?? 0);
}

/**
 * The Session › Maps tab: the simulator's map library (switch between maps,
 * delete the ones not in use), the builds in progress, and the way into the
 * New map form when the server builds maps.
 */
export default function MapsPanel() {
  const state = useMapsState();
  const [view, setView] = useState<"library" | "new">("library");

  // The library is loaded at app start; refresh it when the panel opens so a
  // map built or deleted from another tab shows up.
  useEffect(() => {
    void refreshLibrary();
  }, []);

  return (
    <>
      <Library state={state} onNewMap={() => setView("new")} />
      {view === "new" && state.buildSupport === "enabled" && (
        <NewMapDialog library={state.library} onClose={() => setView("library")} />
      )}
    </>
  );
}

function Library({ state, onNewMap }: { state: MapsState; onNewMap: () => void }) {
  const { library, buildSupport, switching, pending, warning, jobs } = state;
  const busy = switching !== null || pending !== null;
  const limits = library?.builds?.limits;

  return (
    <div className="flex flex-col gap-3 pb-2" aria-busy={state.loading}>
      <div role="status" aria-live="polite" className="px-4 pt-3 empty:hidden">
        {switching && (
          <div className="flex flex-col gap-1.5 rounded-md bg-selected px-3 py-2">
            <span className="text-meta text-foreground">
              {switching.label ? `Switching to ${switching.label}…` : "Switching maps…"}
            </span>
            <span className="text-meta text-muted-foreground">
              The simulation is paused while the new road network loads.
            </span>
            <div className="h-1 overflow-hidden rounded-full bg-foreground/[0.09]" aria-hidden>
              <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
            </div>
          </div>
        )}
      </div>

      {warning && (
        <div
          role="alert"
          className="mx-4 flex items-start gap-2 rounded-md bg-status-warn/10 px-3 py-2 text-meta text-status-warn"
        >
          <span className="flex-1 leading-snug">{warning}</span>
          <button
            type="button"
            onClick={dismissWarning}
            aria-label="Dismiss warning"
            className="rounded px-1 text-meta hover:text-foreground focus-ring"
          >
            Dismiss
          </button>
        </div>
      )}

      <PanelToolbar
        className="border-t border-border-soft first-of-type:border-t-0"
        summary={
          <>
            {library ? count(library.maps.length, "map") : "Library"}
            {limits?.diskQuotaBytes != null && limits.diskUsedBytes != null && (
              <>
                , {formatBytes(limits.diskUsedBytes)} of {formatBytes(limits.diskQuotaBytes)}
              </>
            )}
          </>
        }
      >
        {buildSupport === "enabled" && (
          <CreateButton onClick={onNewMap} disabled={busy}>
            New map
          </CreateButton>
        )}
      </PanelToolbar>

      {limits?.diskQuotaBytes != null && limits.diskUsedBytes != null && (
        <DiskBar used={limits.diskUsedBytes} quota={limits.diskQuotaBytes} />
      )}

      {buildSupport === "disabled" && (
        <p className="mx-4 rounded-md bg-foreground/[0.04] px-3 py-2 text-meta text-muted-foreground">
          Building new maps is turned off on this simulator (<code>ALLOW_MAP_BUILDS</code>). You can
          still switch between the maps already in the library.
        </p>
      )}

      {!library && state.loading && <PanelLoadingState>Reading the map library…</PanelLoadingState>}
      {!library && !state.loading && state.error && (
        <PanelErrorState className="mx-4" onRetry={() => void refreshLibrary()}>
          Could not read the map library: {state.error}
        </PanelErrorState>
      )}

      {library && library.maps.length === 0 && (
        <PanelEmptyState title="The map library is empty">Build one with New map.</PanelEmptyState>
      )}

      {library && library.maps.length > 0 && (
        <ul aria-label="Map library" className="-mt-3 flex flex-col">
          {library.maps.map((map) => (
            <MapRow
              key={map.id}
              map={map}
              active={map.id === library.activeId}
              pending={pending === map.id}
              switchingHere={switching?.id === map.id}
              busy={busy}
              canAddLand={
                buildSupport === "enabled" &&
                landMissing(map) &&
                !jobs.some((j) => j.kind === "land" && j.mapId === map.id && isJobActive(j))
              }
            />
          ))}
        </ul>
      )}

      {buildSupport !== "unsupported" && jobs.length > 0 && (
        <div className="flex flex-col gap-1">
          <Eyebrow className="px-4">Builds</Eyebrow>
          <MapJobs
            jobs={jobs}
            canCancel={buildSupport === "enabled"}
            onCancel={(id) => void cancelJob(id)}
          />
        </div>
      )}
    </div>
  );
}

function DiskBar({ used, quota }: { used: number; quota: number }) {
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  return (
    <div
      role="meter"
      aria-label="Map library disk usage"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${formatBytes(used)} of ${formatBytes(quota)}`}
      className="mx-4 mb-3 h-1 overflow-hidden rounded-full bg-foreground/[0.09]"
    >
      <div
        className={cn("h-full rounded-full", pct >= 90 ? "bg-status-warn" : "bg-accent/70")}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function MapRow({
  map,
  active,
  pending,
  switchingHere,
  busy,
  canAddLand,
}: {
  map: MapMeta;
  active: boolean;
  pending: boolean;
  switchingHere: boolean;
  busy: boolean;
  canAddLand: boolean;
}) {
  const { switchMap } = useModeEntry();
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  /** Being switched to from this window, not from another one. */
  const activating = switchingHere && pending;

  // Move focus into the confirm step and back out of it, so a keyboard user
  // is never left on a button that has just disappeared.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
    else if (wasConfirming.current) deleteRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // The Activate key goes dead during the switch and is gone after it, so the
  // focus it had, or that the question took from it, moves to the row itself.
  useEffect(() => {
    if (!activating) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || rowRef.current?.contains(focused)) {
      rowRef.current?.focus();
    }
  }, [activating]);

  // A switch starting elsewhere cancels a half-made delete decision.
  useEffect(() => {
    if (busy && !pending) setConfirming(false);
  }, [busy, pending]);

  const span = map.bbox ? bboxSpanKm(map.bbox) : null;
  const facts = [
    formatBytes(mapBytes(map)),
    `${map.featureCount.toLocaleString()} roads`,
    map.nodeCount != null ? `${map.nodeCount.toLocaleString()} nodes` : null,
    map.hasBuildings ? "3D buildings" : null,
  ].filter(Boolean);
  const source = sourceText(map.source);

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      aria-label={map.label}
      aria-current={active ? "true" : undefined}
      className={cn("grid grid-cols-[1fr_auto] items-center gap-2.5 focus-ring-inset", ROW)}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-label font-medium text-foreground" title={map.id}>
            {map.label}
          </span>
          {active && <Tag tone="accent">Active</Tag>}
        </div>
        {map.bbox && span && (
          <div className={cn(mono, "mt-0.5 truncate text-meta text-muted-foreground")}>
            {formatCentre(map.bbox)} · {Math.round(span.widthKm)} × {Math.round(span.heightKm)} km
          </div>
        )}
        <div className={cn(mono, "mt-0.5 truncate text-meta text-muted-foreground")}>
          {facts.join(" · ")}
        </div>
        <div className="mt-0.5 truncate text-meta text-muted-foreground">
          {[source, formatDate(map.createdAt)].filter(Boolean).join(" · ")}
        </div>
        {canAddLand && (
          <Button
            variant="outline"
            size="xs"
            className="mt-1.5"
            onClick={() => void addLand(map.id)}
            aria-label={`Add water and parks to ${map.label}`}
            title="This map was built without water, parks and land use"
          >
            Add water and parks
          </Button>
        )}
      </div>
      <div className="flex items-center gap-1 justify-self-end">
        {confirming ? (
          <>
            <Button
              ref={confirmRef}
              size="xs"
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                void remove(map.id);
              }}
              disabled={busy}
              aria-label={`Confirm deleting ${map.label}`}
            >
              Delete
            </Button>
            <Button variant="outline" size="xs" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </>
        ) : (
          <>
            {!active && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => switchMap(() => void activate(map.id))}
                disabled={busy}
                aria-label={`Activate ${map.label}`}
              >
                {switchingHere ? "Switching…" : "Activate"}
              </Button>
            )}
            <Button
              ref={deleteRef}
              size="icon-xs"
              variant="ghost"
              onClick={() => setConfirming(true)}
              disabled={busy || active}
              aria-label={`Delete ${map.label}`}
              title={active ? "The active map cannot be deleted" : `Delete ${map.label}`}
            >
              <TrashIcon />
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
