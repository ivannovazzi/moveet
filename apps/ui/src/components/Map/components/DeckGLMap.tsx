import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import DeckGL, { type DeckGLRef } from "@deck.gl/react";
import {
  AmbientLight,
  DirectionalLight,
  LightingEffect,
  MapView,
  WebMercatorViewport,
} from "@deck.gl/core";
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
import { PathLayer } from "@deck.gl/layers";
import type { Position, RoadNetwork } from "@/types";
import { useResizeObserver } from "@/hooks/useResizeObserver";
import { isPlainClick, noteContextMenu, notePress } from "../pointerPress";
import { resolveCursor, type DeckCursorState } from "../resolveCursor";
import { useDeckViewState } from "../hooks/useDeckViewState";
import { useDeckLayerManager, DeckLayersContext } from "../hooks/useDeckLayers";
import { DeckMapContextProvider } from "../providers/MapContextProvider";
import { DeckControlsProvider } from "../providers/ControlsContextProvider";
import { DeckOverlayProvider } from "../providers/OverlayContextProvider";
import { FLAT_ON_GROUND } from "../flatOnGround";
import { networkBounds } from "@/utils/coordinates";
import { resolveMapColor } from "@/lib/mapColor";
import {
  CULL_MARGIN,
  computeFeatureBounds,
  cullRoadFeatures,
  minorRoadZoom,
  type ViewportBox,
} from "./roadCulling";
import {
  MAJOR_ROAD_MIN_PX,
  MINOR_ROAD_MIN_PX,
  flatten,
  isMajorRoad,
  roadWidthMeters,
} from "./roadStyle";

/**
 * Recompute viewport culling at most this often (ms). Panning fires viewState
 * changes every animation frame; without throttling we would re-cull the whole
 * network ~60x/s. A coarse cadence keeps panning smooth while still updating
 * the bound feature set promptly.
 */
const CULL_THROTTLE_MS = 120;

interface DeckGLMapProps {
  data: RoadNetwork;
  strokeColor?: string;
  /** How strongly the roads stand out from the ground; 0 draws none. */
  strokeOpacity?: number;
  children?: React.ReactNode;
  htmlMarkers?: React.ReactNode;
  onClick?: (event: React.MouseEvent, position: Position) => void;
  onContextClick?: (event: React.MouseEvent, position: Position) => void;
  cursor?: string;
  getTooltip?: (info: PickingInfo) => TooltipContent;
  /**
   * Lock map panning. Drawing tools (e.g. freehand heat zones) set this while
   * engaged so a press-drag draws/edits instead of panning the map - deck.gl's
   * controller pans on pointer events, which a DOM stopPropagation can't stop,
   * so the pan must be disabled at the controller.
   */
  panLocked?: boolean;
}

// Major roads sit a step above minor roads (whose color arrives as `strokeColor`)
// so the trunk network reads first. Both are pitched to stay legible over the
// lifted map ground (`map-backdrop` in index.css); the old near-black-era
// #444 disappeared into it.
const HIGHWAY_COLOR = "#7b8798";
const GROUND_TOKEN = "var(--color-map-ground)";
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

// Separate road features into minor and major roads for distinct styling,
// then cull each group to the current viewport + zoom LOD before binding.
function useRoadLayers(
  data: RoadNetwork,
  strokeColor: string,
  strokeOpacity: number,
  viewportBox: ViewportBox | null,
  zoom: number,
  minorFrom: number
) {
  // Split the (large) feature set and precompute per-feature bounds ONCE per
  // network load. Toggling stroke opacity (showDirections) or panning must not
  // re-run this O(features) work. The bounds arrays are index-aligned with the
  // feature arrays and feed the bbox-intersection test in cullRoadFeatures.
  const { roads, highways, roadBounds, highwayBounds } = useMemo(() => {
    const roads: RoadNetwork["features"] = [];
    const highways: RoadNetwork["features"] = [];
    for (const f of data.features) {
      (isMajorRoad(f.properties) ? highways : roads).push(f);
    }
    return {
      roads,
      highways,
      roadBounds: computeFeatureBounds(roads),
      highwayBounds: computeFeatureBounds(highways),
    };
  }, [data]);

  // Cull to the viewport (+ margin) and zoom LOD. Recomputed only when the
  // (throttled) viewport box or zoom changes — see useThrottledCullInputs — so
  // panning does not re-slice on every animation frame. Highways are major
  // arterials and are never dropped by the LOD filter; only the bbox cull
  // applies to them.
  const visibleRoads = useMemo<readonly RoadNetwork["features"][number][]>(() => {
    if (!viewportBox) return roads;
    return cullRoadFeatures(roads, roadBounds, viewportBox, zoom, CULL_MARGIN, minorFrom);
  }, [roads, roadBounds, viewportBox, zoom, minorFrom]);

  const visibleHighways = useMemo<readonly RoadNetwork["features"][number][]>(() => {
    if (!viewportBox) return highways;
    return cullRoadFeatures(highways, highwayBounds, viewportBox, zoom);
  }, [highways, highwayBounds, viewportBox, zoom]);

  return useMemo(() => {
    const ground = resolveMapColor(GROUND_TOKEN);
    const roadColor = flatten(resolveMapColor(strokeColor), ground, strokeOpacity);
    const highwayColor = flatten(resolveMapColor(HIGHWAY_COLOR), ground, strokeOpacity);
    const shared = {
      ...FLAT_ON_GROUND,
      getPath: (d: RoadNetwork["features"][number]) => d.geometry.coordinates as [number, number][],
      getWidth: (d: RoadNetwork["features"][number]) => roadWidthMeters(d.properties.highway),
      widthUnits: "meters" as const,
      jointRounded: true,
      capRounded: true,
      visible: strokeOpacity > 0,
    };
    // Color/opacity flows through getColor with an updateTriggers key so only
    // the color attribute re-evaluates. Geometry re-uploads only when the
    // bound `data` array actually changes (viewport/zoom cull), and deck.gl
    // diff-updates by the stable layer id, so a color/opacity-only change does
    // not rebind geometry.
    const colorTrigger = `${strokeColor}:${strokeOpacity}`;

    return [
      new PathLayer({
        id: "roads",
        ...shared,
        data: visibleRoads as RoadNetwork["features"],
        getColor: roadColor,
        widthMinPixels: MINOR_ROAD_MIN_PX,
        updateTriggers: { getColor: colorTrigger },
      }),
      new PathLayer({
        id: "highways",
        ...shared,
        data: visibleHighways as RoadNetwork["features"],
        getColor: highwayColor,
        widthMinPixels: MAJOR_ROAD_MIN_PX,
        updateTriggers: { getColor: `${HIGHWAY_COLOR}:${strokeOpacity}` },
      }),
    ];
  }, [visibleRoads, visibleHighways, strokeColor, strokeOpacity]);
}

/**
 * Throttle the culling inputs (viewport bbox + zoom) derived from viewState so
 * the O(features) cull runs at most once per CULL_THROTTLE_MS during a pan/zoom
 * gesture, with a trailing update so the final resting frame is never skipped.
 */
function useThrottledCullInputs(
  viewport: WebMercatorViewport | null,
  zoom: number
): { box: ViewportBox | null; zoom: number } {
  const computeBox = useCallback((): ViewportBox | null => {
    if (!viewport) return null;
    const [west, south, east, north] = viewport.getBounds();
    return [
      [west, south],
      [east, north],
    ];
  }, [viewport]);

  const [inputs, setInputs] = useState<{
    box: ViewportBox | null;
    zoom: number;
  }>(() => ({
    box: computeBox(),
    zoom,
  }));

  const lastRunRef = useRef(0);
  const trailingRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const apply = () => {
      lastRunRef.current = Date.now();
      setInputs({ box: computeBox(), zoom });
    };
    const elapsed = Date.now() - lastRunRef.current;
    if (elapsed >= CULL_THROTTLE_MS) {
      apply();
    } else {
      // Schedule a trailing run so the last gesture frame still updates.
      if (trailingRef.current) clearTimeout(trailingRef.current);
      trailingRef.current = setTimeout(apply, CULL_THROTTLE_MS - elapsed);
    }
    return () => {
      if (trailingRef.current) clearTimeout(trailingRef.current);
    };
  }, [computeBox, zoom]);

  return inputs;
}

export const DeckGLMap: React.FC<DeckGLMapProps> = ({
  data,
  strokeColor = "#33f",
  strokeOpacity = 0.4,
  children,
  onClick,
  onContextClick,
  htmlMarkers,
  cursor = "grab",
  getTooltip,
  panLocked = false,
}) => {
  const [containerRef, size] = useResizeObserver();
  const deckContainerRef = useRef<HTMLDivElement>(null);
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

  // Throttled viewport box + zoom feed the road culling/LOD. Decoupling these
  // from per-frame viewState changes keeps panning smooth on large networks.
  const cullInputs = useThrottledCullInputs(viewport, viewState.zoom ?? 0);
  const fittedZoom = useFittedZoom(data, size.width, size.height);
  const roadLayers = useRoadLayers(
    data,
    strokeColor,
    strokeOpacity,
    cullInputs.box,
    cullInputs.zoom,
    minorRoadZoom(fittedZoom)
  );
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

  /**
   * Lighting for the 3D vehicle meshes (`SimpleMeshLayer` in VehiclesLayer).
   *
   * Nothing else on the map is lit: the road/route `PathLayer`s and the
   * scatterplot/icon layers ignore lighting entirely, and the density
   * `HexagonLayer` is `extruded: false`, so this changes the appearance of the
   * vehicle meshes and nothing else.
   *
   * No shadows. `LightingEffect` will cast them with `_shadow: true`, but each
   * shadow-casting light costs a full extra scene render pass every frame —
   * the single most expensive thing this map could switch on, for a cue that a
   * vehicle at 20px doesn't need. The strong ambient term plus a shallow key
   * light gives the faceted models enough tonal separation on their own.
   */
  const lightingEffect = useMemo(
    () =>
      new LightingEffect({
        ambient: new AmbientLight({ color: [255, 255, 255], intensity: 2.1 }),
        key: new DirectionalLight({
          color: [255, 252, 244],
          intensity: 1.25,
          // From the upper left and behind the camera's default bearing, so the
          // lit face is the one turned towards the viewer.
          direction: [-0.6, -0.8, -1],
        }),
        fill: new DirectionalLight({
          color: [212, 224, 255],
          intensity: 0.65,
          direction: [0.8, 0.6, -0.4],
        }),
      }),
    []
  );
  const effects = useMemo(() => [lightingEffect], [lightingEffect]);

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
  const getCursor = useCallback((state: DeckCursorState) => resolveCursor(cursor, state), [cursor]);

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
                    effects={effects}
                    onClick={handleClick}
                    onLoad={handleLoad}
                    onError={handleDeckError}
                    pickingRadius={5}
                    style={{ position: "relative" }}
                    getCursor={getCursor}
                    getTooltip={getTooltip}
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
