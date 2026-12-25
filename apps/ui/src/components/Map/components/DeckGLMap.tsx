import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import DeckGL, { type DeckGLRef } from "@deck.gl/react";
import { MapView, WebMercatorViewport } from "@deck.gl/core";
import type { Layer, MapViewState, PickingInfo } from "@deck.gl/core";

// `TooltipContent` isn't re-exported from the @deck.gl/core package root
// (only from its internal tooltip-widget module) — mirror deck's own type.
type TooltipContent =
  | null
  | string
  | {
      text?: string;
      html?: string;
      className?: string;
      style?: Partial<CSSStyleDeclaration>;
    };
import { SectionErrorFallback } from "@/components/ErrorBoundary";
import { webgl2Adapter } from "@luma.gl/webgl";
import type { Position, RoadNetwork } from "@/types";
import { useResizeObserver } from "@/hooks/useResizeObserver";
import { isPlainClick, noteContextMenu, notePress } from "../pointerPress";
import { resolveCursor, type DeckCursorState } from "../resolveCursor";
import { useDeckViewState } from "../hooks/useDeckViewState";
import { useLiveTooltip } from "../hooks/useLiveTooltip";
import { useDeckLayerManager, DeckLayersContext } from "../hooks/useDeckLayers";
import { DeckMapContextProvider } from "../providers/MapContextProvider";
import { DeckControlsProvider } from "../providers/ControlsContextProvider";
import { DeckOverlayProvider } from "../providers/OverlayContextProvider";
import { networkBounds } from "@/utils/coordinates";
import { minorRoadZoom } from "./roadCulling";
import { useRoadLayers } from "./useRoadLayers";

interface DeckGLMapProps {
  data: RoadNetwork;
  /** Draw the road network. */
  showRoads?: boolean;
  children?: React.ReactNode;
  htmlMarkers?: React.ReactNode;
  onClick?: (event: React.MouseEvent, position: Position) => void;
  onContextClick?: (event: React.MouseEvent, position: Position) => void;
  cursor?: string;
  /** Whether the pointer is over something that takes the click, whatever `cursor` says. */
  isOverTarget?: () => boolean;
  getTooltip?: (info: PickingInfo) => TooltipContent;
  /** The pointer went off the map, be it onto a panel or a button above it. */
  onPointerLeave?: () => void;
  /**
   * Lock map panning. Drawing tools (e.g. freehand heat zones) set this while
   * engaged so a press-drag draws/edits instead of panning the map - deck.gl's
   * controller pans on pointer events, which a DOM stopPropagation can't stop,
   * so the pan must be disabled at the controller.
   */
  panLocked?: boolean;
}

/** The margin the camera leaves when it fits the network (useDeckViewState). */
const FIT_PADDING_PX = 40;

/**
 * The zoom at which the whole network fits the canvas. Worked out here and not
 * taken from the camera, which moves on from it.
 */
function useFittedZoom(data: RoadNetwork, width: number, height: number): number | null {
  const bounds = useMemo(() => networkBounds(data), [data]);
  return useMemo(() => {
    if (!bounds || !width || !height) return null;
    const { zoom } = new WebMercatorViewport({ width, height }).fitBounds(bounds, {
      padding: FIT_PADDING_PX,
    });
    return Number.isFinite(zoom) ? zoom : null;
  }, [bounds, width, height]);
}

/** The ground far off sinks into a haze as the camera leans back. */
const HAZE_PITCH = [30, 60] as const;

function hazeAt(pitch: number): number {
  const [from, to] = HAZE_PITCH;
  return Math.min(1, Math.max(0, (pitch - from) / (to - from)));
}

export const DeckGLMap: React.FC<DeckGLMapProps> = ({
  data,
  showRoads = true,
  children,
  onClick,
  onContextClick,
  htmlMarkers,
  cursor = "grab",
  isOverTarget,
  getTooltip,
  onPointerLeave,
  panLocked = false,
}) => {
  const [containerRef, size] = useResizeObserver();
  const deckContainerRef = useRef<HTMLDivElement>(null);
  const getLiveTooltip = useLiveTooltip(deckContainerRef, getTooltip);
  const [mapError, setMapError] = useState<Error | null>(null);

  // Surface deck/WebGL failures instead of freezing silently. Layer-scoped
  // errors only affect that layer and are logged; deck-level errors (WebGL
  // context creation/loss) take down the whole canvas, so show the fallback.
  const handleDeckError = useCallback((error: Error, layer?: Layer) => {
    console.error("deck.gl error:", error, layer ?? "(deck-level)");
    if (!layer) setMapError(error);
  }, []);
  const { viewState, onViewStateChange, onInteractionStateChange, controls, fitted } =
    useDeckViewState({
      data,
      width: size.width,
      height: size.height,
    });
  const {
    registeredLayers,
    readLayers,
    pushRef,
    contextValue: layerContextValue,
  } = useDeckLayerManager();
  const deckRef = useRef<DeckGLRef>(null);

  // Build a WebMercatorViewport for context consumers
  const viewport = useMemo(() => {
    if (!size.width || !size.height || !viewState) return null;
    return new WebMercatorViewport({
      width: size.width,
      height: size.height,
      longitude: viewState.longitude,
      latitude: viewState.latitude,
      zoom: viewState.zoom,
      pitch: viewState.pitch ?? 0,
      bearing: viewState.bearing ?? 0,
    });
  }, [size.width, size.height, viewState]);

  const fittedZoom = useFittedZoom(data, size.width, size.height);
  const roadLayers = useRoadLayers(data, viewport, showRoads, minorRoadZoom(fittedZoom));
  // Not memoized: layers published between renders are only in the registry.
  const allLayers = [...registeredLayers.under, ...roadLayers, ...registeredLayers.over];

  // The way past React for layers that change every frame (`useLayerPublisher`).
  useLayoutEffect(() => {
    pushRef.current = () => {
      const deck = deckRef.current?.deck;
      if (!deck) return false;
      const { under, over } = readLayers();
      deck.setProps({ layers: [...under, ...roadLayers, ...over] });
      return true;
    };
  }, [pushRef, readLayers, roadLayers]);

  /** Returns [[west, south], [east, north]] i.e. [[minLng, minLat], [maxLng, maxLat]]. */
  const getBoundingBox = useCallback((): [[number, number], [number, number]] => {
    if (!viewport) {
      return [
        [0, 0],
        [0, 0],
      ];
    }
    const [west, south, east, north] = viewport.getBounds();
    return [
      [west, south],
      [east, north],
    ];
  }, [viewport]);

  const getZoom = useCallback(() => viewState.zoom ?? 0, [viewState.zoom]);
  const getPitch = useCallback(() => viewState.pitch ?? 0, [viewState.pitch]);

  // Stable accessor for the overlay container — passing a fresh closure each
  // render would recompute the overlay context value and re-render every
  // consumer (HTMLMarkers, overlays) on every map render.
  const getRef = useCallback(() => deckContainerRef.current, []);

  const project = useCallback(
    (position: Position): [number, number] | null => {
      if (!viewport) return null;
      const [x, y] = viewport.project([position[0], position[1]]);
      return [x, y];
    },
    [viewport]
  );

  // Map click handler: convert pixel to geo coordinates
  const handleClick = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent: MouseEvent }) => {
      if (!onClick || !info.coordinate || !isPlainClick(event)) return;
      const [lng, lat] = info.coordinate;
      onClick(event.srcEvent as unknown as React.MouseEvent, [lng, lat]);
    },
    [onClick]
  );

  // Context menu: deck.gl doesn't have a built-in onContextMenu, so we attach to the container
  const handleContextMenu = useCallback(
    (evt: React.MouseEvent) => {
      noteContextMenu();
      if (!onContextClick || !viewport) return;
      evt.preventDefault();
      const rect = (evt.currentTarget as HTMLElement).getBoundingClientRect();
      const x = evt.clientX - rect.left;
      const y = evt.clientY - rect.top;
      const coords = viewport.unproject([x, y]);
      onContextClick(evt, [coords[0], coords[1]]);
    },
    [onContextClick, viewport]
  );

  // Cursor feedback: `cursor` is an explicit mode override (dispatch-flow
  // crosshairs, geofence-draw crosshair, …) and always wins. An *idle* cursor
  // — "grab" while browsing, "default" while editing a heat zone with pan
  // locked — yields to deck.gl's own hover/drag state instead, so pickable
  // objects still show a pointer. See resolveCursor: the idle set is why the
  // edit-heatzone arrow doesn't kill hover feedback.
  const getCursor = useCallback(
    (state: DeckCursorState) => resolveCursor(cursor, { ...state, isTarget: isOverTarget?.() }),
    [cursor, isOverTarget]
  );

  // Deck makes its event root focusable, for panning with the arrow keys, but
  // gives it no name and takes no props for it. It is the map's one tab stop.
  const handleLoad = useCallback(() => {
    const root = deckContainerRef.current?.querySelector(".deck-events-root");
    root?.setAttribute("role", "region");
    root?.setAttribute("aria-label", "Map");
  }, []);

  // No key handler here: zoom, fit, tilt and Escape all belong to the app's
  // single keyboard dispatcher (useInteractionKeyboard), so they work wherever
  // the focus is and one press is answered once.

  // Controller config lives on the view (single source of truth — do not also
  // pass `controller` to <DeckGL>). Rotation is on: a modifier-drag (or a
  // right-drag, or two fingers) leans the camera back, and the view state's
  // `maxPitch` stops it at the horizon. Scroll-zoom tracks the wheel directly
  // (no `smooth` interpolation)
  // and inertia is off, so pan/zoom respond immediately instead of gliding —
  // the smoothed variant read as laggy/floaty.
  const MAP_VIEW = useMemo(
    () =>
      new MapView({
        id: "main",
        controller: {
          dragRotate: true,
          touchRotate: true,
          scrollZoom: { smooth: false },
          inertia: 0,
          // Disabled while a drawing tool is engaged so a press-drag draws
          // instead of panning. Zoom stays available.
          dragPan: !panLocked,
        },
      }),
    [panLocked]
  );

  if (mapError) {
    return (
      <div style={{ width: "100%", height: "100%", position: "relative" }}>
        <SectionErrorFallback section="Map" />
      </div>
    );
  }

  return (
    <DeckMapContextProvider
      viewport={viewport}
      viewState={viewState}
      getBoundingBox={getBoundingBox}
      getZoom={getZoom}
      getPitch={getPitch}
      project={project}
    >
      <DeckControlsProvider controls={controls}>
        <DeckOverlayProvider viewport={viewport} getRef={getRef}>
          <DeckLayersContext.Provider value={layerContextValue}>
            <div
              ref={containerRef}
              style={{
                width: "100%",
                height: "100%",
                position: "relative",
                outline: "none",
              }}
              className="has-[.deck-events-root:focus-visible]:ring-inset has-[.deck-events-root:focus-visible]:ring-[3px] has-[.deck-events-root:focus-visible]:ring-ring/50"
              onPointerDownCapture={notePress}
              onPointerLeave={onPointerLeave}
              onContextMenu={handleContextMenu}
            >
              {/* Hidden until the camera has been fitted to the network's
                  bounds: the placeholder view state points at null island, and
                  a frame of open ocean (or of the previous city) before the fit
                  lands reads as the map having loaded the wrong place. The
                  canvas still mounts, so deck warms its WebGL context and
                  builds its layers during the wait. */}
              <div
                ref={deckContainerRef}
                style={{
                  width: "100%",
                  height: "100%",
                  opacity: fitted ? 1 : 0,
                }}
              >
                {size.width > 0 && size.height > 0 && (
                  <DeckGL
                    ref={deckRef}
                    views={MAP_VIEW}
                    viewState={viewState as MapViewState}
                    onViewStateChange={
                      onViewStateChange as Parameters<typeof DeckGL>[0]["onViewStateChange"]
                    }
                    onInteractionStateChange={onInteractionStateChange}
                    layers={allLayers}
                    onClick={handleClick}
                    onLoad={handleLoad}
                    onError={handleDeckError}
                    pickingRadius={5}
                    style={{ position: "relative" }}
                    getCursor={getCursor}
                    getTooltip={getLiveTooltip}
                    deviceProps={{ adapters: [webgl2Adapter] }}
                  >
                    {/* HTML overlay — children rendered as absolute-positioned elements */}
                    {viewport && (
                      <div
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: "100%",
                          pointerEvents: "none",
                        }}
                      >
                        <div style={{ pointerEvents: "auto" }}>{htmlMarkers}</div>
                      </div>
                    )}
                  </DeckGL>
                )}
              </div>
              <div
                aria-hidden
                className="map-haze pointer-events-none absolute inset-x-0 top-0"
                style={{ opacity: hazeAt(viewState.pitch ?? 0) }}
              />
              {/* Layer components (VehiclesLayer, BreadcrumbLayer, etc.) render null
                  and register deck.gl layers via useRegisterLayers hooks. */}
              {children}
            </div>
          </DeckLayersContext.Provider>
        </DeckOverlayProvider>
      </DeckControlsProvider>
    </DeckMapContextProvider>
  );
};
