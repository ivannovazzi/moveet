import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { controlsRef } from "@/components/Map/providers/controls";
import { clickedControl } from "@/lib/focusReturn";
import { toast } from "@/lib/toast";
import { fitNetwork } from "@/Zoom/fitNetwork";
import { MAP_SEARCH_ID } from "@/SearchBar/searchId";
import { stepTempo } from "@/Dock/tempoStep";
import type { MapPickKind } from "./useMapPick";

/**
 * The map's interaction mode — exactly one is active at a time. This is the
 * single answer to "what does a click on the map mean right now", and every
 * modal map tool is a member:
 *
 *  - `dispatch` and `draw-geofence` are *owned* here (their hooks derive an
 *    `active` flag from this union and clean up when it drops);
 *  - `place-job`, `draw-heatzone`, `edit-heatzone` and `pick-point` are
 *    *derived* — those tools own richer state of their own (a two-click draft,
 *    a selected zone id, what a one-click pick is for), so this hook reads
 *    their state instead of duplicating it.
 *
 * Either way the union is authoritative for the dock, the mode rail and the
 * keyboard: entering an owned mode cancels a derived one and vice versa, so two
 * tools can never claim the map at once.
 *
 * Replay is deliberately not a member (it's server-driven via
 * `replayStatus.mode`), but entering any mode is refused while a replay is
 * running, and a replay starting force-exits whatever was active.
 */
export type InteractionMode =
  | { kind: "browse" }
  | { kind: "dispatch" }
  | { kind: "draw-geofence" }
  | { kind: "place-job" }
  | { kind: "draw-heatzone" }
  | { kind: "edit-heatzone"; id: string }
  | { kind: "pick-point"; purpose: MapPickKind };

export type InteractionModeKind = InteractionMode["kind"];

const BROWSE: InteractionMode = { kind: "browse" };
const DISPATCH: InteractionMode = { kind: "dispatch" };
const DRAW_GEOFENCE: InteractionMode = { kind: "draw-geofence" };

export interface InteractionModeApi {
  mode: InteractionMode;
  enterDispatch: () => void;
  enterDrawGeofence: () => void;
  exitToBrowse: () => void;
}

export interface UseInteractionModeOptions {
  replayActive: boolean;
  /**
   * The mode claimed by a tool that owns its own state (job placement, heat
   * zone authoring), or `null` when none is. Computed by the caller from those
   * hooks so this one never mirrors — and so can never drift from — them.
   * Optional: a caller wiring only the owned modes can leave it out.
   */
  derived?: InteractionMode | null;
  /** Cancels whichever derived mode is active. Safe to call when none is. */
  onExitDerived?: () => void;
}

const NO_DERIVED_MODE = () => {};

/**
 * Owns the interaction-mode union. Entering one mode implicitly exits the
 * other: mode-specific cleanup lives with each mode's own hook (useDispatchFlow
 * resets its flow state when its `active` flag drops; GeofenceDrawTool clears
 * its vertices when `active` drops; the derived tools are cancelled through
 * `onExitDerived`), so a plain mode switch here is a clean exit of the previous
 * mode.
 */
export function useInteractionMode({
  replayActive,
  derived = null,
  onExitDerived = NO_DERIVED_MODE,
}: UseInteractionModeOptions): InteractionModeApi {
  const [owned, setOwned] = useState<InteractionMode>(BROWSE);

  // Read through a ref so entering a mode doesn't have to re-memoize every time
  // the caller rebuilds its cancel closure.
  const exitDerivedRef = useRef(onExitDerived);
  exitDerivedRef.current = onExitDerived;

  const enter = useCallback(
    (next: InteractionMode, refusal: string) => {
      if (replayActive) {
        toast.info(refusal);
        return;
      }
      exitDerivedRef.current();
      setOwned(next);
    },
    [replayActive]
  );

  const enterDispatch = useCallback(
    () => enter(DISPATCH, "Dispatch is unavailable during replay"),
    [enter]
  );

  const enterDrawGeofence = useCallback(
    () => enter(DRAW_GEOFENCE, "Geofences cannot be drawn during a replay"),
    [enter]
  );

  const exitToBrowse = useCallback(() => {
    exitDerivedRef.current();
    setOwned(BROWSE);
  }, []);

  // A derived mode starting (from its own panel, the launcher or the palette)
  // outranks an owned one: its hook has already changed what a map click does,
  // so the owned mode has to let go rather than run underneath it.
  const derivedActive = derived !== null;
  useEffect(() => {
    if (derivedActive) setOwned(BROWSE);
  }, [derivedActive]);

  // A replay starting on the server force-exits any active mode.
  useEffect(() => {
    if (replayActive) {
      exitDerivedRef.current();
      setOwned(BROWSE);
    }
  }, [replayActive]);

  const mode = derived ?? owned;

  return useMemo(
    () => ({ mode, enterDispatch, enterDrawGeofence, exitToBrowse }),
    [mode, enterDispatch, enterDrawGeofence, exitToBrowse]
  );
}

// ─── Global keyboard dispatcher ─────────────────────────────────────

export type GlobalKeyAction =
  | "exit-mode"
  | "confirm-mode"
  | "clear-selection"
  | "close-panel"
  | "start-mode"
  | "zoom-in"
  | "zoom-out"
  | "fit-network"
  | "toggle-tilt"
  | "toggle-follow"
  | "play-pause"
  | "record"
  | "reset"
  | "slower"
  | "faster"
  | "search"
  | "shortcuts"
  | "none";

/**
 * Camera keys. Unlike the mode shortcuts these work in *any* mode: moving the
 * camera never changes what a click means, so there is no tool to swap under
 * the operator. `=` is the unshifted `+` on a US keyboard.
 */
const CAMERA_SHORTCUTS: Record<string, GlobalKeyAction> = {
  "+": "zoom-in",
  "=": "zoom-in",
  "-": "zoom-out",
  _: "zoom-out",
  "0": "fit-network",
  t: "toggle-tilt",
  T: "toggle-tilt",
  f: "toggle-follow",
  F: "toggle-follow",
};

/**
 * The run's transport. Offered where the dock offers the same keys: while
 * browsing, and while dispatching, where the operator wants to stop time and
 * think. Recording is browse only, as on the dock.
 */
const TRANSPORT_SHORTCUTS: Record<string, GlobalKeyAction> = {
  " ": "play-pause",
  "[": "slower",
  "]": "faster",
  R: "reset",
};

/** Single-letter shortcuts that start a map mode from browse. */
export const MODE_SHORTCUTS: Record<string, InteractionModeKind> = {
  d: "dispatch",
  j: "place-job",
  g: "draw-geofence",
  h: "draw-heatzone",
};

export interface GlobalKeyContext {
  modeKind: InteractionModeKind;
  /** The active mode's primary (Enter) action can run right now. */
  canConfirmMode: boolean;
  hasSelection: boolean;
  panelOpen: boolean;
  /** One of the dock's popovers (tempo, launcher) lies over everything else. */
  popoverOpen?: boolean;
  /**
   * An overlay that owns its own keyboard (the map context menu, the
   * CreateZoneDialog, the command palette) is open. The global dispatcher must
   * stand down so dismissing a menu doesn't also clear the selection or exit
   * the mode underneath it.
   */
  overlayOpen: boolean;
  /** A replay is on: it plays and pauses, and has no tempo, capture or reset. */
  replaying?: boolean;
}

/**
 * Pure routing for the single window-level keyboard listener.
 *
 * Escape priority: close the popover on top → exit the active map mode → clear the selection (closes the
 * inspector) → close the open dock panel. Enter runs the active mode's primary
 * action (close the polygon, submit the pending dispatch) when it is available.
 * A bare letter in `MODE_SHORTCUTS` starts that mode, but only from browse —
 * mid-mode, a stray keypress must never swap the tool under the operator. The
 * camera keys (`+`/`=`, `-`, `0`, `t`, `f`) are the exception: they move the view without
 * touching the tool, so they work in every mode, and so does `?`.
 */
export function keyActionFor(key: string, ctx: GlobalKeyContext): GlobalKeyAction {
  // While an overlay (context menu / dialog) is open, it owns the keyboard —
  // the app-level actions stand down entirely.
  if (ctx.overlayOpen) return "none";
  const inMode = ctx.modeKind !== "browse";

  if (key === "Escape") {
    if (ctx.popoverOpen) return "close-panel";
    if (inMode) return "exit-mode";
    if (ctx.hasSelection) return "clear-selection";
    if (ctx.panelOpen) return "close-panel";
    return "none";
  }
  if (key === "Enter") {
    return inMode && ctx.canConfirmMode ? "confirm-mode" : "none";
  }
  const camera = CAMERA_SHORTCUTS[key];
  if (camera) return camera;
  if (key === "?") return "shortcuts";
  if (!inMode || ctx.modeKind === "dispatch") {
    const transport = TRANSPORT_SHORTCUTS[key];
    if (transport) return ctx.replaying && transport !== "play-pause" ? "none" : transport;
  }
  if (!inMode && key === "/") return "search";
  if (!inMode && key === "r") return ctx.replaying ? "none" : "record";
  if (!inMode && MODE_SHORTCUTS[key.toLowerCase()]) return "start-mode";
  return "none";
}

export interface GlobalKeyHandlers {
  onExitMode: () => void;
  onConfirmMode: () => void;
  onClearSelection: () => void;
  onClosePanel: () => void;
  onStartMode?: (kind: InteractionModeKind) => void;
  /**
   * Camera actions. Optional: with none passed the dispatcher falls back to the
   * map's module-level controls ref (and, for the fit, the action the
   * map-controls cluster publishes), which is where the cluster's own buttons
   * send their clicks anyway.
   */
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onFitNetwork?: () => void;
  onToggleTilt?: () => void;
  /** Left out while no vehicle is selected: there is nothing to follow. */
  onToggleFollow?: () => void;
  onPlayPause?: () => void;
  onRecord?: () => void;
  onReset?: () => void;
  onShortcuts?: () => void;
}

/** What Enter and Space press, when it is where the keyboard is. */
const PRESSABLE = 'button, a[href], summary, [role="button"], [role="tab"], [role="option"]';

/** Widgets in which a letter jumps to an entry. */
const TYPEAHEAD = 'select, [role="listbox"], [role="menu"], [role="tree"]';

/**
 * The app's ONE window-level keydown listener. Replaces the competing listeners
 * that used to live in useDispatchShortcuts, GeofenceDrawTool, DockPanel,
 * Inspector and DeckGLMap — several of which fired on the same Escape press,
 * so one keystroke unwound two or three things at once. Context and handlers
 * are read through refs so the listener is subscribed exactly once.
 */
export function useInteractionKeyboard(ctx: GlobalKeyContext, handlers: GlobalKeyHandlers): void {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      clickedControl.current = (e.target as Element | null)?.closest?.(PRESSABLE) ?? null;
    };
    const onFocusIn = (e: FocusEvent) => {
      if (e.target !== clickedControl.current) clickedControl.current = null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // An overlay (context menu / dialog / command palette) that already
      // consumed this key marks it handled — never double-fire an app action on
      // top of it. This backs up the `overlayOpen` context flag since
      // window-vs-document listener ordering isn't guaranteed.
      if (e.defaultPrevented) return;
      // Chorded keys belong to the browser and the palette (⌘K), not here.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Don't intercept while typing in inputs/textareas.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        const pressable = target?.closest?.(PRESSABLE);
        if (pressable && pressable !== clickedControl.current) return;
      } else if (e.key.length === 1 && target?.closest?.(TYPEAHEAD)) {
        return;
      }
      const action = keyActionFor(e.key, ctxRef.current);
      if (action === "none") return;
      e.preventDefault();
      // A held key steps the camera; it must not toggle anything over and over.
      if (e.repeat && action !== "zoom-in" && action !== "zoom-out") return;
      const h = handlersRef.current;
      switch (action) {
        case "exit-mode":
          h.onExitMode();
          break;
        case "confirm-mode":
          h.onConfirmMode();
          break;
        case "clear-selection":
          h.onClearSelection();
          break;
        case "close-panel":
          h.onClosePanel();
          break;
        case "start-mode":
          h.onStartMode?.(MODE_SHORTCUTS[e.key.toLowerCase()]);
          break;
        case "zoom-in":
          (h.onZoomIn ?? controlsRef.zoomIn)();
          break;
        case "zoom-out":
          (h.onZoomOut ?? controlsRef.zoomOut)();
          break;
        case "fit-network":
          (h.onFitNetwork ?? fitNetwork)();
          break;
        case "toggle-tilt":
          (h.onToggleTilt ?? controlsRef.toggleTilt)();
          break;
        case "toggle-follow":
          h.onToggleFollow?.();
          break;
        case "play-pause":
          h.onPlayPause?.();
          break;
        case "record":
          h.onRecord?.();
          break;
        case "reset":
          h.onReset?.();
          break;
        case "slower":
          stepTempo(-1);
          break;
        case "faster":
          stepTempo(1);
          break;
        case "search":
          document.getElementById(MAP_SEARCH_ID)?.focus();
          break;
        case "shortcuts":
          h.onShortcuts?.();
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("focusin", onFocusIn);
    };
  }, []);
}
