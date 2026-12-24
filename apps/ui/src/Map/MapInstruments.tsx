import { memo, useId, useRef, useState, type ReactNode } from "react";
import { LayersIcon } from "@/components/Icons";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import ZoomView from "@/Zoom";
import { RAIL_KEY, railKeyState } from "./railKey";

/** Drawn once: everything around it follows the vehicles. */
const Zoom = memo(ZoomView);

/**
 * What stands on the map's left side: the layer keys over the camera keys, and
 * the legends beside them.
 *
 * On a phone these covered half of the map. There the layer keys and the
 * legends fold behind one key and come up together, the keys with their names.
 * They stay mounted while folded, because the overlays draw their legends into
 * the column (see `LegendStack`).
 *
 * The box is click-through as a whole. The keys take the pointer back for
 * themselves.
 */
export default function MapInstruments({
  layers,
  legends,
}: {
  layers: ReactNode;
  legends: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const layersId = useId();
  const layersRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  const folded = !open && "phone:hidden";

  const toggle = () => {
    setOpen(!open);
    if (open) return;
    // The layers come before their key in the document, so opening them moves
    // the focus there. To the group: on a key it would bring up that key's
    // tooltip. Next frame, because folded it cannot take the focus.
    requestAnimationFrame(() =>
      layersRef.current?.querySelector<HTMLElement>('[role="group"]')?.focus()
    );
  };

  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    // Something opened from one of the layers goes first, on a press of its own.
    if (layersRef.current?.querySelector('[aria-expanded="true"]')) return;
    // This press closes the layers and nothing under them.
    event.stopPropagation();
    setOpen(false);
    keyRef.current?.focus();
  };

  return (
    <div className="contents" onKeyDown={closeOnEscape}>
      <div className="pointer-events-auto relative z-10 flex shrink-0 flex-col items-start gap-2 self-end map-narrow:z-auto map-narrow:order-last map-narrow:self-start map-squat:flex-row map-squat:items-end phone:contents">
        <div
          ref={layersRef}
          id={layersId}
          // Clear of the map credit in the corner below it.
          className={cn(
            "phone:pointer-events-auto phone:col-start-2 phone:row-start-2 phone:mb-9 phone:self-end",
            folded
          )}
        >
          {layers}
        </div>
        <div className="flex flex-col items-start gap-2 phone:pointer-events-auto phone:col-start-1 phone:row-span-2 phone:row-start-1 phone:self-end">
          <div className="hidden rounded-surface border border-border surface-glass glass-frost p-1 shadow-elevated phone:flex">
            <Tip label={open ? "Hide layers and legends" : "Layers and legends"} side="right">
              <button
                ref={keyRef}
                type="button"
                aria-label="Layers"
                aria-expanded={open}
                aria-controls={layersId}
                onClick={toggle}
                className={cn(RAIL_KEY, "size-10 justify-center", railKeyState(open, false))}
              >
                <LayersIcon />
              </button>
            </Tip>
          </div>
          <Zoom />
        </div>
      </div>
      <div
        className={cn(
          "contents phone:col-start-2 phone:row-start-1 phone:flex phone:min-h-0 phone:max-h-full phone:flex-col phone:self-end",
          folded
        )}
      >
        {legends}
      </div>
    </div>
  );
}
