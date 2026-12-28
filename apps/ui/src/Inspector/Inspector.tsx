import { formatSimulatedTime } from "@/lib/simulatedTime";
import { cn } from "@/lib/utils";
import type { Fleet, JobDTO, POI, Position, Road, Vehicle } from "@/types";
import { invertLatLng, toMapPosition } from "@/utils/coordinates";
import { formatExactDuration } from "@/utils/duration";
import { roadLengthKm } from "@/utils/roadLength";
import { Eyebrow, StatusDot, Tag, mono } from "@/Dock/DockPanelKit";
import {
  shownFaults,
  shownSpeed,
  statusLabel,
  useVehicleStatus,
  VEHICLE_STATUS_TONE,
} from "@/hooks/vehicleStatus";
import VehicleDirections from "./VehicleDirections";
import VehicleEta from "./VehicleEta";
import VehicleTelemetry from "./VehicleTelemetry";
import VehicleEventTimeline from "./VehicleEventTimeline";
import { useVehicleEventCapture } from "./useVehicleEventCapture";
import { FAULT_KIND_LABEL } from "@/lib/faultPresets";
import type { DeviceFaultInfo } from "@/types";
export { inspectorTitle } from "./inspectorTitle";
import VehicleConditions, { type VehicleConditionsProps } from "./VehicleConditions";

/**
 * The console's Inspect view: whatever the map currently has selected.
 *
 * It used to be a floating aside at the map's right edge, with its own
 * frame, its own header and its own close button — and its own claim on
 * `mapInsets`, because a camera flying to the vehicle it was describing would
 * otherwise put that vehicle behind it. It is a console section now (see
 * `shell/Console`), so the frame, the header and the inset claim all belong to
 * the console, and what is left here is the content.
 *
 * Selection is passed in via props (App owns the selection state). Unlike every
 * other section this one is allowed to render empty — the selection can be
 * cleared while the console is open, and a surface that vanished out from under
 * the operator would read as a bug. Empty means *empty*: the console's header
 * already says "Inspect" with nothing after it, which is the whole message. A
 * line of copy explaining where selections come from pushed the panel's own
 * layout around for something the operator learns once.
 *
 * Six sections for a vehicle: identity fields, its conditions (with park and
 * relocate), the ETA and what it is made of, live telemetry sparklines,
 * turn-by-turn steps with route progress, and an event timeline.
 *
 * Performance note: this component is *not* wired to the vehicle hot path. Its
 * `vehicle` prop comes from App's already-throttled (1 Hz) `useVehicles`
 * snapshot, and the sparklines poll `vehicleStore` on their own 1 Hz timer from
 * a leaf component rather than subscribing to it. Nothing here re-renders per
 * position tick.
 */
export interface InspectorProps {
  /** The selected vehicle, if any. */
  vehicle?: Vehicle;
  /** The selected POI, if any. Ignored when a vehicle is set. */
  poi?: POI;
  /** The selected road, if any. Ignored when a vehicle or a POI is set. */
  road?: Road;
  /** Resolved fleet for the selected vehicle (App resolves it from `fleetId`). */
  fleet?: Fleet;
  /** The live job this vehicle is carrying, if any (App resolves it from the board). */
  job?: JobDTO;
  /**
   * Conditions on the selected vehicle and its park/relocate actions. App
   * resolves them; absent renders no section (e.g. a POI is selected).
   */
  conditions?: VehicleConditionsProps;
}

/**
 * What is known about the selection, a quiet label over each value. They sit
 * beside each other as the width allows: one full-width line per value pushed
 * the analysis below them off the screen.
 */
function Facts({ children }: { children: React.ReactNode }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.75rem,1fr))] gap-x-4 gap-y-2.5 px-4 py-3">
      {children}
    </dl>
  );
}

function Fact({
  label,
  wide,
  children,
}: {
  label: string;
  /** Takes two places: coordinates do not fit in one. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd
        className="truncate text-label font-medium text-foreground first-letter:uppercase"
        title={typeof children === "string" ? children : undefined}
      >
        {children}
      </dd>
    </div>
  );
}

/** Format a [lng, lat] position as a `lat, lng` pair. */
function formatCoords([lng, lat]: Position): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

/**
 * A time of a device's report, on the clock of the simulated world like every
 * other time here. The sample's own `timestamp` is real time, for the systems the
 * telemetry is sent to.
 */
function DeviceTime({ at }: { at: number }) {
  return <span className={mono}>{formatSimulatedTime(at, { seconds: true })}</span>;
}

/**
 * What the simulated DEVICE is doing to this vehicle's telemetry.
 *
 * Renders nothing for a device with no fault profile (the common case), so the
 * inspector is unchanged unless faults are actually armed. When they are, this
 * is the difference between "the map looks wrong" and "this tracker is frozen".
 */
function DeviceFaults({ faults, isOffline }: { faults?: DeviceFaultInfo; isOffline: boolean }) {
  if (!faults) return null;

  const active = faults.active;
  const battery = faults.battery;
  const skewSeconds = faults.skewMs != null ? Math.round(faults.skewMs / 1000) : undefined;

  return (
    <div className="shrink-0 border-t border-border-soft pt-3">
      <div className="flex items-center justify-between gap-2 px-4">
        <Eyebrow>Device</Eyebrow>
        {active.length === 0 ? (
          <Tag tone="ok">Reporting clean</Tag>
        ) : (
          <span className="flex flex-wrap justify-end gap-1">
            {active.map((kind) => (
              <Tag key={kind} tone={kind === "battery_dead" ? "error" : "warn"}>
                {FAULT_KIND_LABEL[kind]}
              </Tag>
            ))}
          </span>
        )}
      </div>
      <Facts>
        {battery != null && (
          <Fact label="Battery">
            <span className={cn(mono, battery <= 10 && "text-status-error")}>
              {`${Math.round(battery)}%`}
            </span>
          </Fact>
        )}
        {skewSeconds != null && skewSeconds !== 0 && (
          <Fact label="Clock skew">
            <span className={cn(mono, "text-status-warn")}>
              {skewSeconds > 0 ? "+" : "−"}
              {formatExactDuration(Math.abs(skewSeconds))}
            </span>
          </Fact>
        )}
        {/* An offline device's last fix is dated at the top. */}
        {!isOffline && faults.reportedAt != null && (
          <Fact label="Device time">
            <DeviceTime at={faults.reportedAt + (faults.skewMs ?? 0)} />
          </Fact>
        )}
      </Facts>
    </div>
  );
}

/** Length of a road: metres under 1 km, one-decimal km above. */
function formatLength(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

/** What the network knows about a road: how long it is, in how many pieces, and where. */
function RoadSummary({ road }: { road: Road }) {
  const points = road.streets.flat();
  const middle = points[Math.floor(points.length / 2)];
  return (
    <Facts>
      <Fact label="Type">Road</Fact>
      <Fact label="Length">
        <span className={mono}>{formatLength(roadLengthKm(road))}</span>
      </Fact>
      <Fact label="Segments">
        <span className={mono}>{road.streets.length}</span>
      </Fact>
      {middle && (
        <Fact label="Midpoint" wide>
          <span className={mono}>{formatCoords(middle)}</span>
        </Fact>
      )}
    </Facts>
  );
}

export default function Inspector({ vehicle, poi, road, fleet, job, conditions }: InspectorProps) {
  // Mounted for as long as the console's Inspect view is, so this is the
  // app-lifetime home for per-vehicle event capture — history exists for a
  // vehicle selected long after the events happened.
  useVehicleEventCapture();

  // Escape is deliberately NOT handled here. The view is driven by the
  // selection, and Escape-to-clear-selection is one branch of the app's single
  // keyboard dispatcher (useInteractionKeyboard) — a listener here would also
  // fire on the press that exits dispatch or cancels a geofence draw.

  const statusOf = useVehicleStatus();
  const status = vehicle ? statusOf(vehicle) : "idle";
  const speed = vehicle ? shownSpeed(vehicle.speed, status) : null;
  const isOffline = status === "offline";

  return (
    <div role="region" aria-label="Inspector" className="flex min-h-0 flex-1 flex-col">
      {vehicle && (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Identity stays pinned; the analysis sections below it scroll. */}
          <div className="shrink-0">
            <Facts>
              <Fact label="Status">
                <span className="flex items-center gap-1.5">
                  <StatusDot tone={VEHICLE_STATUS_TONE[status]} />
                  {statusLabel(vehicle, status)}
                </span>
              </Fact>
              <Fact label="Speed">
                {speed === null ? "Unknown" : <span className={mono}>{speed} km/h</span>}
              </Fact>
              {isOffline && vehicle.faults?.reportedAt != null && (
                <Fact label="Last report">
                  <DeviceTime at={vehicle.faults.reportedAt} />
                </Fact>
              )}
              <Fact label="Heading">
                <span className={mono}>{Math.round(vehicle.heading)}°</span>
              </Fact>
              {vehicle.altitude !== undefined && (
                <Fact label="Altitude">
                  <span className={mono} title="Above sea level">
                    {Math.round(vehicle.altitude)} m
                  </span>
                </Fact>
              )}
              <Fact label="Type">{vehicle.type}</Fact>
              <Fact label="Fleet">{fleet?.name ?? vehicle.fleetId ?? "None"}</Fact>
              {job && (
                <Fact label="Job">
                  <span className="inline-flex items-center gap-1.5">
                    <span className={mono}>{job.reference}</span>
                    {job.slaBreached && <Tag tone="error">Late</Tag>}
                  </span>
                </Fact>
              )}
              <Fact label="ID">
                <span className={mono} title={vehicle.id}>
                  {vehicle.id}
                </span>
              </Fact>
              <Fact label="Coordinates" wide>
                <span className={mono}>{formatCoords(vehicle.position)}</span>
              </Fact>
            </Facts>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            {conditions && conditions.vehicleId === vehicle.id && (
              <VehicleConditions {...conditions} />
            )}
            <DeviceFaults faults={shownFaults(vehicle.faults, status)} isOffline={isOffline} />
            {/* `etaSeconds` rides the vehicle sample, recomputed by the
                simulator every tick from where the vehicle is on its route. */}
            <VehicleEta vehicleId={vehicle.id} etaSeconds={vehicle.etaSeconds} />
            <VehicleTelemetry vehicleId={vehicle.id} />
            {/* Vehicle positions are [lng, lat] here; edge coords are [lat, lng].
                Invert so the active-step lookup compares matching axes. */}
            <VehicleDirections
              vehicleId={vehicle.id}
              position={invertLatLng(vehicle.position)}
              heading={vehicle.heading}
            />
            <VehicleEventTimeline vehicleId={vehicle.id} />
          </div>
        </div>
      )}

      {poi && !vehicle && (
        <Facts>
          <Fact label="Type">{poi.type}</Fact>
          <Fact label="ID">
            <span className={mono} title={poi.id}>
              {poi.id}
            </span>
          </Fact>
          <Fact label="Coordinates" wide>
            <span className={mono}>{formatCoords(toMapPosition(poi.coordinates))}</span>
          </Fact>
        </Facts>
      )}

      {road && !vehicle && !poi && <RoadSummary road={road} />}
    </div>
  );
}
