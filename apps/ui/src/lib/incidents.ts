import type { IncidentDTO, IncidentType } from "@/types";
import { formatDuration } from "@/utils/duration";
import { formatSimulatedTime } from "./simulatedTime";

export const INCIDENT_TYPES: { value: IncidentType; label: string }[] = [
  { value: "accident", label: "Accident" },
  { value: "closure", label: "Road closure" },
  { value: "construction", label: "Construction" },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Simulated ms, or null until somebody removes it. */
export type IncidentDuration = number | null;

/** How long an incident lasts when nobody says: about as long as a real one. */
const USUAL_DURATION: Record<IncidentType, IncidentDuration> = {
  accident: 30 * MINUTE,
  closure: null,
  construction: 4 * HOUR,
};

export const DURATIONS: IncidentDuration[] = [
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  4 * HOUR,
  null,
];

export const SEVERITIES = [
  { value: 0.2, label: "Minor" },
  { value: 0.5, label: "Elevated" },
  { value: 0.8, label: "Critical" },
];

/** What the next incident placed by hand gets. */
export interface IncidentSettings {
  /** Undefined: as long as its type usually lasts. */
  duration?: IncidentDuration;
  severity: number;
}

export const DEFAULT_INCIDENT_SETTINGS: IncidentSettings = { severity: 0.5 };

export function durationFor(type: IncidentType, settings: IncidentSettings): IncidentDuration {
  return settings.duration === undefined ? USUAL_DURATION[type] : settings.duration;
}

/** A closed road is closed: how severe that is says nothing. */
export const hasSeverity = (type: IncidentType) => type !== "closure";

/** `30 min`, `4 h`, `Until removed`. */
export function durationLabel(duration: IncidentDuration): string {
  return duration === null ? "Until removed" : formatDuration(duration / 1000);
}

/** The word for it: a bare "42%" did not say of what. */
export function severityName(severity: number): string {
  if (severity >= 0.66) return "Critical";
  return severity >= 0.33 ? "Elevated" : "Minor";
}

export function incidentName(type: IncidentType): string {
  return INCIDENT_TYPES.find((known) => known.value === type)?.label ?? type;
}

/** `Accident, elevated, ends 14:32`. */
export function describeIncident({ type, severity, expiresAt }: IncidentDTO): string {
  return [
    incidentName(type),
    hasSeverity(type) && severityName(severity).toLowerCase(),
    expiresAt === null ? "until removed" : `ends ${formatSimulatedTime(expiresAt)}`,
  ]
    .filter(Boolean)
    .join(", ");
}
