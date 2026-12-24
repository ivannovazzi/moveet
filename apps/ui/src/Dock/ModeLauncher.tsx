import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { InteractionModeKind } from "@/hooks/useInteractionMode";
import { MODE_LAUNCH_ITEMS } from "./modeDescriptors";
import { PlusIcon } from "@/components/Icons";
import { Kbd } from "./DockBarKit";
import { ROW_ACTION } from "./DockPanelKit";

export interface ModeLauncherProps {
  /** Starts a map mode. Already guarded by the caller. */
  onStart: (kind: InteractionModeKind) => void;
  /** Nothing can be started while the simulator is unreachable. */
  disabled?: boolean;
  /**
   * Open state lives in `useDockNavigation`, not here: the launcher, the tempo
   * panel and an expanded section are three surfaces over the same map, and
   * only one of them is ever open. Local state let two of them coexist.
   */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The work dock at rest: one menu holding every way to put the map into a mode,
 * with the same bare-key shortcuts the keyboard dispatcher honours. The panels
 * keep their own entry buttons — this is the surface that makes the set
 * discoverable without knowing which panel owns which tool.
 */
export default function ModeLauncher({
  onStart,
  disabled = false,
  open,
  onOpenChange,
}: ModeLauncherProps) {
  return (
    <div className="flex items-center">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            id="dock-new"
            disabled={disabled}
            aria-label="New map action"
            className={cn(
              "flex h-[2.625rem] items-center gap-1.5 rounded-md pl-2.5 pr-3",
              "text-label font-semibold",
              "transition-[background-color,color,box-shadow] duration-fast ease-standard",
              "focus-ring",
              "disabled:pointer-events-none disabled:opacity-40",
              "text-accent-ink hover:bg-hover active:bg-press",
              open && "bg-selected"
            )}
          >
            <PlusIcon className="size-4" />
            New
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="New map action"
          align="start"
          side="top"
          sideOffset={12}
          className="w-80 border-border surface-glass-strong glass-frost-strong p-1 shadow-floating"
        >
          <ul className="flex flex-col">
            {MODE_LAUNCH_ITEMS.map((item) => (
              <li key={item.kind}>
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onStart(item.kind);
                  }}
                  className={cn(
                    "group flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left",
                    ROW_ACTION
                  )}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground transition-colors duration-fast group-hover:text-foreground [&_svg]:size-4">
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-label font-medium text-foreground">
                      {item.label}
                    </span>
                    <span className="block truncate text-meta text-muted-foreground">
                      {item.description}
                    </span>
                  </span>
                  <Kbd>{item.shortcut}</Kbd>
                </button>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
