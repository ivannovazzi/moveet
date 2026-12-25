import { useEffect, useMemo, useState } from "react";
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { PathStyleExtension, type PathStyleExtensionProps } from "@deck.gl/extensions";
import type { Layer } from "@deck.gl/core";
import type { Position } from "@/types";
import { useDirections, type DirectionState } from "@/hooks/useDirections";
import { useDirectionHighlight } from "@/hooks/directionHighlightStore";
import { vehicleStore } from "@/hooks/vehicleStore";
import { placeOnRoute } from "@/utils/directionSteps";
import { invertLatLng } from "@/utils/coordinates";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { useMapContext } from "@/components/Map/hooks";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { resolveMapColor } from "@/lib/mapColor";
import { ALWAYS_AHEAD_M, RouteTrimExtension, type RouteTrimProps } from "./routeTrimExtension";
import {
  CASING_TOKEN,
  LABEL_PRIORITY,
  LABEL_TOKEN,
  mapLabelProps,
  useVisibleLabels,
  type LabelItem,
} from "@/lib/mapLabels";

type RGBA = [number, number, number, number];
type LngLat = [number, number];

const SELECTED_TOKEN = "var(--color-route-selected)";
const HOVER_TOKEN = "var(--color-route-hover)";
/** The driven part of the route recedes to the same grey as an idle vehicle. */
const TRAVELLED_TOKEN = "var(--color-status-idle)";

const ROUTE_WIDTH_PX = 5;
/** Dark outline under the remaining route so it separates from roads and traffic. */
const CASING_ALPHA = 210;
const CASING_WIDTH_PX = 9;
/** Soft glow under the casing; it is what makes the route findable at city zoom. */
const GLOW_ALPHA = 55;
const GLOW_WIDTH_PX = 18;
/** Already-driven part of the route: present for context, visually recessed. */
const TRAVELLED_ALPHA = 150;
const TRAVELLED_WIDTH_PX = 3;
/** Hover preview dash, in multiples of line width: [dash, gap]. */
const HOVER_DASH: [number, number] = [2.5, 1.5];
const SOLID: [number, number] = [0, 0];

/**
 * Chevron spacing on screen. Converted to meters for the current zoom, so the
 * rhythm stays constant while zooming. (Not CollisionFilterExtension: it
 * matches picking colours, and a non-pickable layer would filter out every
 * icon; making chevrons pickable would steal hover from the route and vehicles.)
 */
const ARROW_SPACING_PX = 72;
/** Distance-readout label size and offset, shared with the declutter pass. */
const DISTANCE_LABEL_SIZE = 12;
const DISTANCE_LABEL_OFFSET: [number, number] = [0, -20];
const MAX_ARROWS = 1500;
const ARROW_SIZE_PX = 12;
const ARROW_ALPHA = 235;
/** Arrows are resampled per half zoom level, not on every zoom frame. */
const ARROW_ZOOM_STEP = 0.5;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const CHEVRON_PX = 32;
let chevronIcon: { url: string; width: number; height: number; mask: boolean } | null = null;

/**
 * East-pointing chevron sprite, drawn once to a canvas and handed to IconLayer
 * as a PNG data URL. Not an SVG URL: loaders.gl decodes icons through
 * createImageBitmap, which rejects SVG blobs, so an SVG icon silently never
 * appears. Same approach as the vehicle atlas.
 */
function getChevronIcon() {
  if (chevronIcon) return chevronIcon;
  const canvas = document.createElement("canvas");
  canvas.width = CHEVRON_PX;
  canvas.height = CHEVRON_PX;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(11, 6);
    ctx.lineTo(21, 16);
    ctx.lineTo(11, 26);
    ctx.stroke();
  }
  chevronIcon = {
    url: ctx ? canvas.toDataURL() : "",
    width: CHEVRON_PX,
    height: CHEVRON_PX,
    mask: true,
  };
  return chevronIcon;
}
const dashStyle = new PathStyleExtension({ dash: true });
const routeTrim = new RouteTrimExtension();
/**
 * What the lines of a route have in common. A route that ends where it began is
 * not a loop: closed, its points would no longer be those of `getRouteAt`.
 */
const ROUTE_LINE = {
  ...FLAT_ON_GROUND,
  _pathType: "open" as const,
  positionFormat: "XY" as const,
  widthUnits: "pixels" as const,
  jointRounded: true,
  capRounded: true,
};

/** Ground meters per screen pixel in deck.gl's 512px-tile Web Mercator. */
function metersPerPixel(zoom: number, lat: number): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/** How often the distance left is read again. The line itself is cut anew in every frame. */
const PROGRESS_POLL_MS = 1000;
/** The chevrons begin at a multiple of this, so that they are not laid out anew as it drives, m. */
const ARROWS_FROM_STEP_M = 500;

interface DirectionData {
  id: string;
  direction: DirectionState;
  color: RGBA;
  /** Hover is a preview: dashed, whole, no glow or casing. */
  preview: boolean;
}

interface PathDatum extends DirectionData {
  path: LngLat[];
  /** How far along the route each point is, m. */
  along: number[];
}

interface WaypointData {
  position: LngLat;
  index: number;
  isCurrent: boolean;
  isCompleted: boolean;
  /** From a hover preview rather than the committed (selected) route. */
  preview: boolean;
  color: RGBA;
  label: string;
  stopsLeftLabel?: string;
  /** 0 (origin) → 1 (destination) — drives a size/opacity progression cue. */
  progress: number;
}

interface LabelData {
  id: string;
  position: LngLat;
  text: string;
  color: RGBA;
}

interface ArrowDatum {
  position: LngLat;
  angle: number;
  /** How far along the route it is, m. */
  along: number;
}

interface DestinationDatum {
  position: LngLat;
  halo: boolean;
  color: RGBA;
}

/** Where a vehicle is on its route. */
interface Progress {
  /** Metres from the start of the route, as the map draws it. */
  at: number;
  /** Km from the vehicle to the end of the route. */
  leftKm: number;
}

interface DirectionProps {
  selected?: string;
  hovered?: string;
}

/** Route polyline in map order ([lng, lat]); one point per node. */
function routePath(direction: DirectionState): LngLat[] {
  const edges = direction.route.edges;
  const coords: LngLat[] = edges.map((edge) => invertLatLng(edge.start.coordinates) as LngLat);
  const last = edges[edges.length - 1];
  if (last) coords.push(invertLatLng(last.end.coordinates) as LngLat);
  return coords;
}

const flatPath = ({ path }: PathDatum): number[] => path.flat();

/** From one point of a path to the next, m, east and north. */
function metersTo([lng0, lat0]: LngLat, [lng1, lat1]: LngLat): [number, number] {
  const kx = 111_320 * Math.cos((((lat0 + lat1) / 2) * Math.PI) / 180);
  return [(lng1 - lng0) * kx, (lat1 - lat0) * 110_540];
}

/** How far along a path each of its points is, m. */
export function distancesAlong(path: LngLat[]): number[] {
  let along = 0;
  return path.map((point, i) => {
    if (i > 0) along += Math.hypot(...metersTo(path[i - 1], point));
    return along;
  });
}

/**
 * Asks where a vehicle is on its route: where it is drawn, as its last report is
 * ahead of that. Cheap to ask again within a frame. Null while it is unknown.
 */
export function trackOnRoute(
  vehicleId: string,
  { route }: DirectionState,
  along: number[]
): () => Progress | null {
  let seen: Position | undefined;
  let progress: Progress | null = null;
  return () => {
    const drawn = vehicleStore.getDrawnPosition(vehicleId);
    if (!drawn) return null;
    if (seen && seen[0] === drawn[0] && seen[1] === drawn[1]) return progress;
    seen = drawn;
    // Store and edge coordinates are both [lat, lng].
    const place = placeOnRoute(route.edges, drawn, vehicleStore.getDrawnHeading(vehicleId));
    if (!place) {
      progress = null;
      return progress;
    }
    const { edgeIndex, share, leftKm } = place;
    const start = along[edgeIndex];
    progress = { at: start + (along[edgeIndex + 1] - start) * share, leftKm };
    return progress;
  };
}

/**
 * Chevron positions every `spacingM` along a path, each rotated to the local
 * direction of travel (deck.gl angles are degrees counter-clockwise from east,
 * matching the east-pointing chevron sprite). They are counted from the start of
 * the path, so that they lie still on the road; the ones before `fromM` are left
 * out.
 */
export function sampleArrows(path: LngLat[], spacingM: number, fromM = 0): ArrowDatum[] {
  const arrows: ArrowDatum[] = [];
  let next = (Math.max(0, Math.ceil(fromM / spacingM - 0.5)) + 0.5) * spacingM;
  let start = 0;
  for (let i = 0; i < path.length - 1 && arrows.length < MAX_ARROWS; i++) {
    const [lng0, lat0] = path[i];
    const [lng1, lat1] = path[i + 1];
    const [dx, dy] = metersTo(path[i], path[i + 1]);
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    while (next <= start + len && arrows.length < MAX_ARROWS) {
      const t = (next - start) / len;
      arrows.push({
        position: [lng0 + (lng1 - lng0) * t, lat0 + (lat1 - lat0) * t],
        angle,
        along: next,
      });
      next += spacingM;
    }
    start += len;
  }
  return arrows;
}

/**
 * Where the selected vehicle is along its route, for what is written about it.
 * Asked on a slow poll rather than per frame, and state is only set when the
 * vehicle moved, so a parked vehicle never re-renders the route.
 */
function useRouteProgress(track: (() => Progress | null) | undefined): Progress | null {
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(() => {
    if (!track) {
      setProgress(null);
      return;
    }
    const update = () => setProgress(track());
    update();
    const timer = setInterval(update, PROGRESS_POLL_MS);
    return () => clearInterval(timer);
  }, [track]);

  return progress;
}

export default function DirectionMap({ selected, hovered }: DirectionProps) {
  const directions = useDirections({ selected, hovered });

  // Only the selected/hovered vehicles are ever rendered (at most 2 entries).
  // Key the memo on THEIR direction data rather than the whole `directions`
  // Map reference — `useDirections` hands back a new Map reference on every
  // WS update to ANY vehicle, so keying on it directly rebuilds every
  // path/waypoint layer whenever an unrelated vehicle reroutes, even though
  // the selected/hovered vehicle's own data didn't change.
  const hoveredDirection = hovered ? directions.get(hovered) : undefined;
  const selectedDirection = selected ? directions.get(selected) : undefined;
  const { viewState, viewport } = useMapContext();
  const zoomBucket = Math.round((viewState?.zoom ?? 12) / ARROW_ZOOM_STEP) * ARROW_ZOOM_STEP;

  // Selected route geometry, whole. Where the vehicle is on it is asked for as it
  // is drawn. Shared by the route layers and the chevrons, which rebuild on
  // different inputs (route vs zoom).
  const selectedRoute = useMemo(() => {
    if (!selected || !selectedDirection) return null;
    const path = routePath(selectedDirection);
    const along = distancesAlong(path);
    const track = trackOnRoute(selected, selectedDirection, along);
    const { edges, distance } = selectedDirection.route;
    return {
      path,
      along,
      track,
      trim: {
        routeStart: () => track()?.at ?? null,
        extensions: [routeTrim],
      },
      wholeKm: edges.length > 0 ? edges.reduce((km, e) => km + e.distance, 0) : distance,
    };
  }, [selected, selectedDirection]);
  const progress = useRouteProgress(selectedRoute?.track);

  // The distance readouts are decluttered against every other map label, so
  // they are built here and attached below, once the pass has run.
  const built = useMemo(() => {
    // Resolved here, not at module load: resolveMapColor caches its first
    // answer, which at module-eval time predates the stylesheet.
    const casingRgba = resolveMapColor(CASING_TOKEN, CASING_ALPHA);
    const travelledRgba = resolveMapColor(TRAVELLED_TOKEN, TRAVELLED_ALPHA);
    const labelRgba = resolveMapColor(LABEL_TOKEN);

    const items: DirectionData[] = [];
    if (hovered && hoveredDirection && hovered !== selected) {
      items.push({
        id: `${hovered}--hovered`,
        direction: hoveredDirection,
        color: resolveMapColor(HOVER_TOKEN),
        preview: true,
      });
    }
    if (selected && selectedDirection) {
      items.push({
        id: `${selected}--selected`,
        direction: selectedDirection,
        color: resolveMapColor(SELECTED_TOKEN),
        preview: false,
      });
    }

    if (items.length === 0) {
      return { layers: [] as Layer[], pathData: [] as PathDatum[], stopLabels: [] as LabelData[] };
    }

    // Build path data using geo coords [lng, lat] — deck.gl MapView handles projection
    const pathData: PathDatum[] = items.map((item) => {
      if (!item.preview && selectedRoute) {
        return { ...item, path: selectedRoute.path, along: selectedRoute.along };
      }
      const path = routePath(item.direction);
      return { ...item, path, along: path.map(() => ALWAYS_AHEAD_M) };
    });
    const destination = selectedRoute?.path[selectedRoute.path.length - 1] ?? null;
    const committed = pathData.filter((d) => !d.preview && d.path.length >= 2);
    const selectedColor = committed[0]?.color;

    // Build waypoint data
    const waypointData: WaypointData[] = [];
    for (const item of items) {
      const { waypoints, currentWaypointIndex } = item.direction;
      if (!waypoints || waypoints.length <= 1) continue;

      const cwi = currentWaypointIndex ?? 0;
      const remaining = waypoints.length - cwi;

      const lastWaypointIdx = waypoints.length - 1;
      for (let i = 0; i < waypoints.length; i++) {
        const wp = waypoints[i];
        const [lng, lat] = invertLatLng(wp.position as Position);

        waypointData.push({
          position: [lng, lat],
          index: i,
          isCurrent: i === cwi,
          isCompleted: i < cwi,
          preview: item.preview,
          color: item.color,
          label: String(i + 1),
          stopsLeftLabel:
            i === waypoints.length - 1 && remaining > 0
              ? `${remaining} stop${remaining === 1 ? "" : "s"} left`
              : undefined,
          progress: lastWaypointIdx === 0 ? 1 : i / lastWaypointIdx,
        });
      }
    }

    const stopLabels: LabelData[] = [];
    for (const wp of waypointData) {
      if (wp.stopsLeftLabel) {
        stopLabels.push({
          id: `stops-${wp.index}`,
          position: wp.position,
          text: wp.stopsLeftLabel,
          color: wp.color,
        });
      }
    }

    const glowLayer =
      committed.length > 0
        ? new PathLayer<PathDatum, RouteTrimProps<PathDatum>>({
            ...ROUTE_LINE,
            ...selectedRoute?.trim,
            id: "direction-paths-glow",
            data: committed,
            getPath: flatPath,
            getRouteAt: (d) => d.along,
            getColor: (d) => [d.color[0], d.color[1], d.color[2], GLOW_ALPHA],
            getWidth: GLOW_WIDTH_PX,
          })
        : null;

    const travelledLayer =
      committed.length > 0
        ? new PathLayer<PathDatum, RouteTrimProps<PathDatum>>({
            ...ROUTE_LINE,
            ...selectedRoute?.trim,
            id: "direction-paths-travelled",
            data: committed,
            getPath: flatPath,
            getRouteAt: (d) => d.along,
            routePart: "behind",
            getColor: travelledRgba,
            getWidth: TRAVELLED_WIDTH_PX,
          })
        : null;

    const casingLayer =
      committed.length > 0
        ? new PathLayer<PathDatum, RouteTrimProps<PathDatum>>({
            ...ROUTE_LINE,
            ...selectedRoute?.trim,
            id: "direction-paths-casing",
            data: committed,
            getPath: flatPath,
            getRouteAt: (d) => d.along,
            getColor: casingRgba,
            getWidth: CASING_WIDTH_PX,
          })
        : null;

    const pathLayer = new PathLayer<
      PathDatum,
      PathStyleExtensionProps<PathDatum> & RouteTrimProps<PathDatum>
    >({
      ...ROUTE_LINE,
      ...selectedRoute?.trim,
      id: "direction-paths",
      data: pathData,
      getPath: flatPath,
      getRouteAt: (d) => d.along,
      getColor: (d) => d.color,
      getWidth: (d) => (d.preview ? ROUTE_WIDTH_PX - 2 : ROUTE_WIDTH_PX),
      widthMinPixels: 2,
      getDashArray: (d) => (d.preview ? HOVER_DASH : SOLID),
      dashJustified: true,
      extensions: [dashStyle, routeTrim],
    });

    const destinationData: DestinationDatum[] =
      destination && selectedColor
        ? [
            { position: destination, halo: true, color: selectedColor },
            { position: destination, halo: false, color: selectedColor },
          ]
        : [];
    const destinationLayer =
      destinationData.length > 0
        ? new ScatterplotLayer<DestinationDatum>({
            id: "direction-destination",
            data: destinationData,
            getPosition: (d) => d.position,
            getRadius: (d) => (d.halo ? 15 : 7),
            getFillColor: (d) => (d.halo ? [d.color[0], d.color[1], d.color[2], 60] : d.color),
            getLineColor: (d) => (d.halo ? [0, 0, 0, 0] : labelRgba),
            getLineWidth: (d) => (d.halo ? 0 : 2.5),
            stroked: true,
            radiusUnits: "pixels",
            lineWidthUnits: "pixels",
          })
        : null;

    // The route runs to the current waypoint, so the destination pin already
    // marks it; a numbered dot under the pin would just double the marker.
    const markerData =
      destinationData.length > 0
        ? waypointData.filter((wp) => !(wp.isCurrent && !wp.preview))
        : waypointData;

    const scatterLayer =
      markerData.length > 0
        ? new ScatterplotLayer<WaypointData>({
            id: "direction-waypoints",
            data: markerData,
            getPosition: (d) => d.position,
            // Size/opacity ramp from origin (small, dim) to destination (full
            // size, opaque) — a lightweight "progression" cue.
            getRadius: (d) => (d.isCurrent ? 7 : 4 + d.progress * 2),
            getFillColor: (d) =>
              d.isCurrent
                ? d.color
                : resolveMapColor(CASING_TOKEN, Math.round(90 + d.progress * 120)),
            getLineColor: (d) => (d.isCurrent ? labelRgba : d.color),
            getLineWidth: 1.5,
            stroked: true,
            lineWidthUnits: "pixels",
            radiusUnits: "pixels",
            radiusMinPixels: 4,
          })
        : null;

    const waypointTextLayer =
      markerData.length > 0
        ? new TextLayer<WaypointData>({
            ...mapLabelProps(10),
            id: "direction-waypoint-labels",
            data: markerData,
            getPosition: (d) => d.position,
            getText: (d) => d.label,
            getColor: (d) => (d.isCurrent ? labelRgba : d.color),
            getTextAnchor: "middle",
            getAlignmentBaseline: "center",
          })
        : null;

    return {
      layers: [
        glowLayer,
        travelledLayer,
        casingLayer,
        pathLayer,
        destinationLayer,
        scatterLayer,
        waypointTextLayer,
      ].filter((l): l is NonNullable<typeof l> => l !== null) as Layer[],
      pathData,
      stopLabels,
    };
  }, [hovered, hoveredDirection, selected, selectedDirection, selectedRoute]);

  // Distance reads at the end of the route, where the eye lands, instead of
  // an arbitrary midpoint vertex. Apart from the layers above: it counts down
  // as the vehicle drives, and they stay as they are.
  const kmLeft = (progress?.leftKm ?? selectedRoute?.wholeKm ?? 0).toFixed(1);
  const labelData = useMemo<LabelData[]>(
    () => [
      ...built.pathData
        .filter((d) => d.path.length >= 2)
        .map((d) => ({
          id: d.id,
          position: d.path[d.path.length - 1],
          text: d.preview ? `${d.direction.route.distance.toFixed(1)} km` : `${kmLeft} km left`,
          color: d.color,
        })),
      ...built.stopLabels,
    ],
    [built, kmLeft]
  );

  const distanceLabelItems = useMemo<LabelItem[]>(
    () =>
      labelData.map((d) => ({
        id: d.id,
        position: d.position,
        text: d.text,
        size: DISTANCE_LABEL_SIZE,
        priority: LABEL_PRIORITY.routeDistance,
        pixelOffset: DISTANCE_LABEL_OFFSET,
      })),
    [labelData]
  );

  const visibleDistances = useVisibleLabels(
    "direction-distance-labels",
    distanceLabelItems,
    viewport ?? null,
    zoomBucket
  );

  const layers = useMemo(() => {
    const data = labelData.filter((d) => visibleDistances.has(d.id));
    if (data.length === 0) return built.layers;
    return [
      ...built.layers,
      new TextLayer<LabelData>({
        ...mapLabelProps(DISTANCE_LABEL_SIZE),
        id: "direction-distance-labels",
        data,
        getPosition: (d) => d.position,
        getText: (d) => d.text,
        getColor: (d) => d.color,
        getTextAnchor: "middle",
        getAlignmentBaseline: "bottom",
        getPixelOffset: DISTANCE_LABEL_OFFSET,
        background: true,
        getBackgroundColor: resolveMapColor("var(--color-popover)", 220),
        backgroundPadding: [6, 3],
      }),
    ];
  }, [built, labelData, visibleDistances]);

  useRegisterLayers("directions", layers);

  // ─── Direction chevrons ────────────────────────────────────────────
  const arrowsFrom = Math.floor((progress?.at ?? 0) / ARROWS_FROM_STEP_M) * ARROWS_FROM_STEP_M;
  const arrowLayers = useMemo(() => {
    if (!selectedRoute || selectedRoute.path.length < 2) return [];
    const { path, trim } = selectedRoute;
    const spacingM = ARROW_SPACING_PX * metersPerPixel(zoomBucket, path[0][1]);
    const data = sampleArrows(path, spacingM, arrowsFrom);
    const icon = getChevronIcon();
    if (data.length === 0 || !icon.url) return [];
    return [
      new IconLayer<ArrowDatum, RouteTrimProps<ArrowDatum>>({
        ...trim,
        id: "direction-arrows",
        data,
        getRouteAt: (d) => d.along,
        getPosition: (d) => d.position,
        getIcon: () => icon,
        getAngle: (d) => d.angle,
        getColor: resolveMapColor(LABEL_TOKEN, ARROW_ALPHA),
        getSize: ARROW_SIZE_PX,
        sizeUnits: "pixels",
        billboard: false,
      }),
    ];
  }, [selectedRoute, zoomBucket, arrowsFrom]);

  // Above the route line (directions, 50), below the step highlight (52).
  useRegisterLayers("direction-arrows", arrowLayers, 51);

  // ─── Step highlight ────────────────────────────────────────────────
  // When a turn-by-turn step is hovered/pinned in the inspector, overlay the
  // matching sub-path (and a dot at the maneuver point) for the SELECTED
  // vehicle. Kept in its own memo + layer group so hovering a row only rebuilds
  // this cheap slice, not the base route path (which can span 800+ edges).
  const { hovered: hoveredStep, pinned: pinnedStep } = useDirectionHighlight();
  const step = hoveredStep ?? pinnedStep;

  const highlightLayers = useMemo(() => {
    if (!step || step.vehicleId !== selected || !selectedDirection) return [];
    const edges = selectedDirection.route.edges;
    const start = Math.max(0, step.start);
    const end = Math.min(edges.length, step.end);
    if (end <= start) return [];

    const path: LngLat[] = [];
    for (let i = start; i < end; i++) {
      path.push(invertLatLng(edges[i].start.coordinates as Position) as LngLat);
    }
    path.push(invertLatLng(edges[end - 1].end.coordinates as Position) as LngLat);

    const core: RGBA = resolveMapColor(LABEL_TOKEN);
    const halo: RGBA = resolveMapColor(LABEL_TOKEN, 70);
    // depth test always passes so the overlay paints over the coincident base
    // route path (same z-plane) instead of z-fighting with it. (luma.gl v9 uses
    // `depthCompare`, not the old `depthTest` flag.)
    const noDepth = { depthCompare: "always" as const };
    return [
      // Soft glow beneath the core so the highlight reads over both the blue
      // route line and warm traffic colouring.
      new PathLayer<{ path: LngLat[] }>({
        id: "direction-step-highlight-halo",
        data: [{ path }],
        getPath: (d) => d.path,
        getColor: halo,
        getWidth: 12,
        widthUnits: "pixels",
        widthMinPixels: 9,
        jointRounded: true,
        capRounded: true,
        parameters: noDepth,
      }),
      new PathLayer<{ path: LngLat[] }>({
        id: "direction-step-highlight-path",
        data: [{ path }],
        getPath: (d) => d.path,
        getColor: core,
        getWidth: 6,
        widthUnits: "pixels",
        widthMinPixels: 4,
        jointRounded: true,
        capRounded: true,
        parameters: noDepth,
      }),
      new ScatterplotLayer<{ position: LngLat }>({
        id: "direction-step-highlight-start",
        data: [{ position: path[0] }],
        getPosition: (d) => d.position,
        getRadius: 6,
        radiusUnits: "pixels",
        radiusMinPixels: 5,
        getFillColor: resolveMapColor(SELECTED_TOKEN),
        getLineColor: core,
        getLineWidth: 2,
        stroked: true,
        lineWidthUnits: "pixels",
        parameters: noDepth,
      }),
    ];
  }, [step, selected, selectedDirection]);

  // Sits just above the base "directions" group (50) but below vehicles (70).
  useRegisterLayers("direction-highlight", highlightLayers, 52);

  return null;
}
