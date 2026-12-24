import { useCallback, useEffect, useMemo } from "react";
import { FitIcon, TiltIcon, ZoomIn, ZoomOut } from "@/components/Icons";
import { useMapControls } from "@/components/Map/hooks";
import { useNetworkContext } from "@/data/useData";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import { networkBounds } from "@/utils/coordinates";
import { setFitNetwork } from "./fitNetwork";

/** Rail-key styling, shared by the three cluster keys. */
const KEY_CLASS = cn(
  "flex size-[2.125rem] shrink-0 cursor-pointer items-center justify-center rounded-md",
  "text-muted-foreground transition-[background-color,color] duration-fast ease-standard",
  "hover:bg-foreground/[0.05] hover:text-foreground",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent",
  "disabled:hover:text-muted-foreground",
  "[&_svg]:size-4"
);

/**
 * The map-controls cluster: fit, tilt, zoom in, zoom out.
 *
 * Two zoom keys alone read as an orphan on a wheel/trackpad map — they are the
 * one thing the operator never needs a button for. What *isn't* reachable by
 * gesture is getting back: pan far enough and the network is off screen with
 * nothing on the map saying which way home is. "Fit network" is that key, and
 * it is why the cluster exists; the zoom pair rides along for touch and for
 * anyone who prefers a discrete step.
 *
 * Styled as rail keys (34px, `rounded-md`, muted icon) in the same glass box as
 * the visibility rail directly above it, and stacked the same way — so the left
 * edge is one 44px column of keys on one left edge, rather than two clusters
 * that happen to be near each other. The rail says what the map draws; the
 * cluster says where the camera is looking.
 *
 * It used to sit *beside* the rail, offset by `left-beside-rail` — a token
 * holding the rail's own width, so the cluster moved only if someone remembered
 * to move it. Where the column sits and where it ends are the grid's business
 * now (see `shell/ShellGrid.tsx`).
 */
export default function Zoom() {
  const { zoomIn, zoomOut, setBounds, toggleTilt } = useMapControls();
  // `useNetwork` (App) owns the fetch; this reads the same context so mounting
  // the cluster does not start a second `/network` request.
  const { network } = useNetworkContext();

  const bounds = useMemo(() => networkBounds(network), [network]);

  const fit = useCallback(() => {
    if (bounds) setBounds(bounds);
  }, [bounds, setBounds]);

  // Publish the composed action for the `0` shortcut and the command palette,
  // neither of which can read the network context for itself.
  useEffect(() => {
    if (!bounds) return;
    setFitNetwork(fit);
    return () => setFitNetwork(null);
  }, [bounds, fit]);

  return (
    <div
      role="group"
      aria-label="Map controls"
      className="flex animate-fade-up flex-col gap-0.5 map-short:grid map-short:grid-cols-2 rounded-lg border border-border surface-glass glass-frost p-1 shadow-elevated"
    >
      <Tip label="Fit network" keys="0" side="right">
        <button
          type="button"
          onClick={fit}
          disabled={!bounds}
          aria-label="Fit network"
          className={KEY_CLASS}
        >
          <FitIcon />
        </button>
      </Tip>
      {/* A toggle, not a stepper: the tilt is a way of looking at the map, and
          one press always returns to flat — including from a pitch a drag
          left behind. It carries no pressed state because the drag can change
          the pitch without the cluster hearing about it; a key that sometimes
          lied about which way it was pointing would be worse than one that
          just toggles. */}
      <Tip label="Tilt map" keys="T" side="right">
        <button type="button" onClick={toggleTilt} aria-label="Tilt map" className={KEY_CLASS}>
          <TiltIcon />
        </button>
      </Tip>
      <Tip label="Zoom in" keys="+" side="right">
        <button type="button" onClick={zoomIn} aria-label="Zoom in" className={KEY_CLASS}>
          <ZoomIn />
        </button>
      </Tip>
      <Tip label="Zoom out" keys="−" side="right">
        <button type="button" onClick={zoomOut} aria-label="Zoom out" className={KEY_CLASS}>
          <ZoomOut />
        </button>
      </Tip>
    </div>
  );
}
