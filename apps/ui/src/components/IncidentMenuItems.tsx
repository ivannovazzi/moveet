import { Ban, Construction, Gauge, Hourglass, TriangleAlert } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DURATIONS,
  INCIDENT_TYPES,
  SEVERITIES,
  durationFor,
  formatDuration,
  severityName,
  type IncidentSettings,
} from "@/lib/incidents";
import type { IncidentType } from "@/types";

const ICONS = { accident: TriangleAlert, closure: Ban, construction: Construction };

const USUAL = "usual";
// Grey does not read on the highlighted row, so the hint takes its colour there.
const HINT =
  "ml-0 flex-1 pl-4 text-right tracking-normal [[role=menuitem]:focus_&]:text-inherit [[role=menuitem][data-state=open]_&]:text-inherit";

export interface IncidentMenuItemsProps {
  settings: IncidentSettings;
  onSettingsChange: (settings: IncidentSettings) => void;
  onCreate: (type: IncidentType) => void;
}

/**
 * The entries of a menu that creates incidents. A type creates one right away,
 * with the duration written next to it; how long and how severe can be set
 * first, which leaves the menu open.
 */
export function IncidentMenuItems({
  settings,
  onSettingsChange,
  onCreate,
}: IncidentMenuItemsProps) {
  const keepOpen = (event: Event) => event.preventDefault();
  return (
    <>
      {INCIDENT_TYPES.map(({ value, label }) => {
        const Icon = ICONS[value];
        return (
          <DropdownMenuItem key={value} onSelect={() => onCreate(value)}>
            <Icon />
            {label}
            <DropdownMenuShortcut className={HINT}>
              {formatDuration(durationFor(value, settings))}
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Hourglass />
          Duration
          <DropdownMenuShortcut className={HINT}>
            {settings.duration === undefined ? "By type" : formatDuration(settings.duration)}
          </DropdownMenuShortcut>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={settings.duration === undefined ? USUAL : String(settings.duration)}
              onValueChange={(value) =>
                onSettingsChange({
                  ...settings,
                  duration: DURATIONS.find((duration) => String(duration) === value),
                })
              }
            >
              <DropdownMenuRadioItem value={USUAL} onSelect={keepOpen}>
                By type
              </DropdownMenuRadioItem>
              {DURATIONS.map((duration) => (
                <DropdownMenuRadioItem
                  key={String(duration)}
                  value={String(duration)}
                  onSelect={keepOpen}
                >
                  {formatDuration(duration)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger title="How much it slows traffic. A closure has none.">
          <Gauge />
          Severity
          <DropdownMenuShortcut className={HINT}>
            {severityName(settings.severity)}
          </DropdownMenuShortcut>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={String(settings.severity)}
              onValueChange={(value) => onSettingsChange({ ...settings, severity: Number(value) })}
            >
              {SEVERITIES.map(({ value, label }) => (
                <DropdownMenuRadioItem key={value} value={String(value)} onSelect={keepOpen}>
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    </>
  );
}
