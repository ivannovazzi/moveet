import { useCallback, useEffect, useRef, useState } from "react";
import { Shuffle } from "lucide-react";
import type { IncidentDTO, IncidentType } from "@/types";
import { SquaredButton } from "@/components/Inputs";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IncidentMenuItems } from "@/components/IncidentMenuItems";
import { usePlaceName } from "@/hooks/usePlaceName";
import { showOnMap } from "@/lib/mapFocus";
import { count } from "@/lib/plural";
import {
  DEFAULT_INCIDENT_SETTINGS,
  hasSeverity,
  severityName,
  type IncidentSettings,
} from "@/lib/incidents";
import { cn } from "@/lib/utils";
import { simulatedNow } from "@/lib/simulatedTime";
import { formatClock } from "@/utils/duration";
import { AlertIcon, TrashIcon } from "@/components/Icons";
import { LList, LRow, Tag, mono, type SevTone } from "@/Dock/DockPanelKit";
import {
  CreateButton,
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelToolbar,
} from "./PanelPrimitives";

interface IncidentsProps {
  incidents: IncidentDTO[];
  createRandom: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Asks where on the map an incident of this type goes. */
  onPlace: (type: IncidentType) => void;
  /** How long the next one lasts and how severe it is. */
  settings?: IncidentSettings;
  onSettingsChange?: (settings: IncidentSettings) => void;
  error?: string | null;
  /** Reads the list again after an error. */
  onRetry?: () => void;
}

/**
 * Bucket the 0–1 severity float into a three-tier tag tone so the row
 * carries more than a binary error/warn signal: critical (red), elevated
 * (amber), minor (idle grey). The exact float is still surfaced numerically.
 */
function severityTone(severity: number): SevTone {
  const s = severity ?? 0;
  if (s >= 0.66) return "error";
  if (s >= 0.33) return "warn";
  return "idle";
}

function formatSeverity(severity: number): string {
  return `${Math.round((severity ?? 0) * 100)}%`;
}

function formatTimeRemaining(expiresAt: number | null): string {
  if (expiresAt === null) return "until removed";
  if (!Number.isFinite(expiresAt)) return "—";
  return formatClock((expiresAt - simulatedNow()) / 1000);
}

export default function Incidents({
  incidents,
  createRandom,
  remove,
  onPlace,
  settings = DEFAULT_INCIDENT_SETTINGS,
  onSettingsChange,
  error,
  onRetry,
}: IncidentsProps) {
  const place = usePlaceName();
  const [, setTick] = useState(0);
  const [autoGenerate, setAutoGenerate] = useState(false);
  const createRandomRef = useRef(createRandom);
  createRandomRef.current = createRandom;

  const toggleAutoGenerate = useCallback((selected: boolean) => setAutoGenerate(selected), []);

  useEffect(() => {
    if (incidents.length === 0) return;
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [incidents.length]);

  useEffect(() => {
    if (!autoGenerate) return;
    createRandomRef.current();
    let timeoutId: ReturnType<typeof setTimeout>;
    const scheduleNext = () => {
      const ms = 15_000 + Math.random() * 15_000;
      timeoutId = setTimeout(() => {
        createRandomRef.current();
        scheduleNext();
      }, ms);
    };
    scheduleNext();
    return () => clearTimeout(timeoutId);
  }, [autoGenerate]);

  return (
    <>
      <PanelHeader
        title="Incidents"
        subtitle={
          incidents.length === 0
            ? "Monitor closures, accidents, and construction events."
            : `${count(incidents.length, "active disruption")} on the network`
        }
        badge={<PanelBadge>{incidents.length}</PanelBadge>}
      />

      <PanelBody className="gap-3">
        <PanelToolbar
          summary={incidents.length === 0 ? "No incidents" : count(incidents.length, "incident")}
        >
          <label
            className="mr-1.5 inline-flex cursor-pointer items-center gap-2"
            title="A random incident every 15 to 30 seconds, while this panel is open"
          >
            <span className="text-meta text-muted-foreground">Auto</span>
            <Switch
              checked={autoGenerate}
              onCheckedChange={toggleAutoGenerate}
              aria-label="Auto-generate incidents"
            />
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <CreateButton>Create incident</CreateButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <IncidentMenuItems
                settings={settings}
                onSettingsChange={(next) => onSettingsChange?.(next)}
                onCreate={onPlace}
              />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void createRandom()}>
                <Shuffle />
                Random incident
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </PanelToolbar>
        {error ? <PanelErrorState onRetry={onRetry}>{error}</PanelErrorState> : null}
        {incidents.length === 0 && !error ? (
          <PanelEmptyState icon={<AlertIcon />} title="No active incidents">
            Create one, or turn on Auto to get a random one every 15 to 30 seconds.
          </PanelEmptyState>
        ) : null}

        <LList className="-mt-3">
          {incidents.map((incident) => {
            const graded = hasSeverity(incident.type);
            const tone = graded ? severityTone(incident.severity) : "error";
            const where = place(incident.position);
            return (
              <LRow
                key={incident.id}
                primary={<span className="capitalize">{incident.type}</span>}
                secondary={where}
                onSelect={() => showOnMap(incident.position)}
                selectLabel={`Show ${incident.type} at ${where} on the map`}
                badge={
                  !graded ? (
                    // Closed is closed: its severity changes nothing in the simulation.
                    <Tag tone="error">Road closed</Tag>
                  ) : (
                    <Tag tone={tone}>
                      <span title={`Severity ${formatSeverity(incident.severity)}`}>
                        {severityName(incident.severity)}
                      </span>
                    </Tag>
                  )
                }
                meta={
                  <>
                    <span className={cn(mono, "whitespace-nowrap text-meta text-muted-foreground")}>
                      {formatTimeRemaining(incident.expiresAt)}
                    </span>
                    <SquaredButton
                      className="flex-shrink-0"
                      icon={<TrashIcon />}
                      variant="ghost"
                      tone="danger"
                      aria-label={`Remove ${incident.type} at ${where}`}
                      title="Remove incident"
                      onClick={() => remove(incident.id)}
                    />
                  </>
                }
              />
            );
          })}
        </LList>
      </PanelBody>
    </>
  );
}
