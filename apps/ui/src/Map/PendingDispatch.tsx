import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ScatterplotLayer, PathLayer, TextLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import type { DirectionResult, DispatchAssignment, Vehicle } from "@/types";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { useMapContext, useOverlay } from "@/components/Map/hooks";
import {
  clickSlop,
  createClickSuppressor,
  followPointer,
  hitRadius,
  isMainPress,
} from "@/components/Map/pointerDrag";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useSentRoutes } from "@/hooks/useSentRoutes";
import { resolveMapColor } from "@/lib/mapColor";
import {
  CASING_TOKEN,
  LABEL_PRIORITY,
  LABEL_TOKEN,
  mapLabelProps,
  useVisibleLabels,
  type LabelItem,
} from "@/lib/mapLabels";
import { useSettledZoom } from "./hooks/useSettledZoom";
import type { WaypointRef } from "@/hooks/useDispatchFlow";

interface PendingDispatchProps {
  assignments: DispatchAssignment[];
  vehicles: Vehicle[];
  /** When true, waypoints are draggable / deletable. False during DISPATCH/RESULTS. */
  editable: boolean;
  /** What came of the dispatch: the vehicles that were sent get their route drawn. */
  results?: DirectionResult[];
  onMoveWaypointGroup: (refs: WaypointRef[], newLat: number, newLng: number) => void;
  onRemoveWaypointGroup: (refs: WaypointRef[]) => void;
}

/** The pending-dispatch overlay shares the draw tool's blue; hover is the
 *  interaction amber used for vehicle hover rings. */
const DRAW_TOKEN = "var(--color-overlay-draw)";
const HOVER_TOKEN = "var(--color-overlay-hover)";
const LINE_ALPHA = 120;
/** Routes of sent vehicles: dimmer and thinner than the one route that is selected. */
const ROUTE_ALPHA = 220;
const ROUTE_WIDTH_PX = 3;
const ROUTE_CASING_ALPHA = 200;
const ROUTE_CASING_WIDTH_PX = 6;

const HIT_PX = 12;
const DRAG_THRESHOLD_PX = 3;

/** Stable empty arrays so an inactive memo never re-registers. */
const NO_LAYERS: Layer[] = [];
const NO_RESULTS: DirectionResult[] = [];
const NO_SHAPES: Shapes = {
  multiMarkers: [],
  multiLines: [],
  singleMarkers: [],
};

/** Vehicle-name label size and offsets, shared with the declutter pass. */
const LABEL_SIZE = 12;
const MULTI_LABEL_OFFSET: [number, number] = [0, -14];
const SINGLE_LABEL_OFFSET: [number, number] = [0, -10];

/** A waypoint marker's geometry: everything about it that hovering can't change. */
interface BaseMarkerDatum {
  key: string;
  position: [number, number]; // [lng, lat]
  label: string; // "1", "2", ...
  index: number;
  isMultiStop: boolean;
}

interface MarkerDatum extends BaseMarkerDatum {
  enlarged: boolean;
}

interface LineDatum {
  path: [number, number][];
  vehicleId: string;
}

/** What the assignments alone determine — the input to both layer memos. */
interface Shapes {
  multiMarkers: BaseMarkerDatum[];
  multiLines: LineDatum[];
  singleMarkers: BaseMarkerDatum[];
}

/** How many vehicles are named at a stop they share, before the rest is a number. */
const MAX_NAMES = 3;

/** `Truck 1, Truck 2`, or `Truck 1 and 11 more`. */
function joinNames(names: string[]): string {
  return names.length <= MAX_NAMES ? names.join(", ") : `${names[0]} and ${names.length - 1} more`;
}

/** Waypoints at one place, and the place: `[lat, lng]`, like the waypoints themselves. */
interface WaypointGroup {
  refs: WaypointRef[];
  position: [number, number];
}

function groupKey(lat: number, lng: number): string {
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/** Group identical-position waypoints across assignments so they drag/delete as one. */
function buildGroups(assignments: DispatchAssignment[]): Map<string, WaypointGroup> {
  const groups = new Map<string, WaypointGroup>();
  for (const a of assignments) {
    for (let i = 0; i < a.waypoints.length; i++) {
      const wp = a.waypoints[i];
      const key = groupKey(wp.position[0], wp.position[1]);
      const bucket = groups.get(key);
      const ref: WaypointRef = { vehicleId: a.vehicleId, waypointIndex: i };
      if (bucket) bucket.refs.push(ref);
      else groups.set(key, { refs: [ref], position: wp.position });
    }
  }
  return groups;
}

function pixDist(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.hypot(dx, dy);
}

export default memo(function PendingDispatch({
  assignments,
  vehicles,
  editable,
  results = NO_RESULTS,
  onMoveWaypointGroup,
  onRemoveWaypointGroup,
}: PendingDispatchProps) {
  const routes = useSentRoutes(results);
  const { viewport, getZoom } = useMapContext();
  const { mapHTMLElement } = useOverlay();
  const { settledZoom } = useSettledZoom(getZoom());

  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);

  const vehicleMap = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);
  const groups = useMemo(() => buildGroups(assignments), [assignments]);

  // Refs for stable access inside native DOM handlers
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const moveRef = useRef(onMoveWaypointGroup);
  moveRef.current = onMoveWaypointGroup;
  const removeRef = useRef(onRemoveWaypointGroup);
  removeRef.current = onRemoveWaypointGroup;

  // Clear transient state when editing turns off
  useEffect(() => {
    if (!editable) {
      setHoverKey(null);
      setDragKey(null);
    }
  }, [editable]);

  // ── Native DOM event handlers (drag / right-click delete / hover) ──
  useEffect(() => {
    if (!editable || !mapHTMLElement) return;

    /** What the last press was made with. */
    let pointerType = "mouse";
    /** A stop is held down, from the press to the release. */
    let held = false;
    /** It has also been moved, further than a click may stray. */
    let dragged = false;
    let stopFollowing: (() => void) | null = null;
    const clickSuppressor = createClickSuppressor();

    const getMouse = (e: MouseEvent): { px: [number, number]; geo: [number, number] } | null => {
      const vp = viewportRef.current;
      if (!vp) return null;
      const rect = mapHTMLElement.getBoundingClientRect();
      const px: [number, number] = [e.clientX - rect.left, e.clientY - rect.top];
      const geoArr = vp.unproject(px);
      if (!geoArr) return null;
      return { px, geo: [geoArr[0], geoArr[1]] };
    };

    /** Find the waypoint group key closest to the given pixel, within threshold. */
    const findGroup = (px: [number, number]): string | null => {
      const vp = viewportRef.current;
      if (!vp) return null;
      const reach = hitRadius(pointerType, HIT_PX);
      let bestKey: string | null = null;
      let bestDist = Infinity;
      for (const key of groupsRef.current.keys()) {
        const [latStr, lngStr] = key.split(",");
        const lat = parseFloat(latStr);
        const lng = parseFloat(lngStr);
        const p = vp.project([lng, lat]);
        const d = pixDist(px[0], px[1], p[0], p[1]);
        if (d <= reach && d < bestDist) {
          bestDist = d;
          bestKey = key;
        }
      }
      return bestKey;
    };

    const release = () => {
      stopFollowing?.();
      stopFollowing = null;
      held = false;
      dragged = false;
      setDragKey(null);
    };

    const handlePointerDown = (e: PointerEvent) => {
      pointerType = e.pointerType;
      if (!isMainPress(e)) return;
      const m = getMouse(e);
      if (!m) return;
      const key = findGroup(m.px);
      const group = key === null ? undefined : groupsRef.current.get(key);
      if (!group) return;

      // Intercept before deck.gl's pan controller sees it.
      e.stopPropagation();
      release();
      held = true;
      const downPx = m.px;
      // Taken at the press: the groups are keyed by place, and the first move
      // already gives this one another key.
      const { refs, position } = group;
      const moveTo = (lat: number, lng: number) => {
        moveRef.current(refs, lat, lng);
        setDragKey(groupKey(lat, lng));
      };
      stopFollowing = followPointer(e, {
        onMove: (move) => {
          const at = getMouse(move);
          if (!at) return;
          if (!dragged) {
            const d = pixDist(downPx[0], downPx[1], at.px[0], at.px[1]);
            if (d <= clickSlop(move.pointerType, DRAG_THRESHOLD_PX)) return;
            dragged = true;
          }
          // waypoint.position is stored as [lat, lng]
          moveTo(at.geo[1], at.geo[0]);
        },
        onEnd: () => {
          // Suppress the synthetic click so App.tsx's onMapClick doesn't also
          // treat this as "add a new waypoint at the release point".
          clickSuppressor.arm();
          release();
        },
        onCancel: () => {
          if (dragged) moveTo(position[0], position[1]);
          release();
        },
      });
    };

    // The mouse event that follows the press on a stop: without a default, it
    // neither selects text nor moves the focus.
    const handleMouseDown = (e: MouseEvent) => {
      if (!held) return;
      e.stopPropagation();
      e.preventDefault();
    };

    // A finger points at nothing once it is lifted, so it lights up no stop.
    const handlePointerMove = (e: PointerEvent) => {
      if (held || e.pointerType === "touch") return;
      const m = getMouse(e);
      if (!m) return;
      const key = findGroup(m.px);
      setHoverKey(key);
    };

    const handlePointerLeave = () => {
      if (held) return;
      setHoverKey(null);
    };

    // A right click, or a long press where the browser makes one of it.
    const handleContextMenu = (e: MouseEvent) => {
      const m = getMouse(e);
      if (!m) return;
      const key = findGroup(m.px);
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      // It is being moved: not a wish to be rid of it.
      if (dragged) return;
      // The press goes with the stop, or a move after it would find another one
      // in its place.
      release();
      const group = groupsRef.current.get(key);
      if (group) removeRef.current(group.refs);
      setHoverKey(null);
    };

    mapHTMLElement.addEventListener("pointerdown", handlePointerDown, true);
    mapHTMLElement.addEventListener("mousedown", handleMouseDown, true);
    mapHTMLElement.addEventListener("pointermove", handlePointerMove);
    mapHTMLElement.addEventListener("pointerleave", handlePointerLeave);
    mapHTMLElement.addEventListener("contextmenu", handleContextMenu, true);

    return () => {
      mapHTMLElement.removeEventListener("pointerdown", handlePointerDown, true);
      mapHTMLElement.removeEventListener("mousedown", handleMouseDown, true);
      mapHTMLElement.removeEventListener("pointermove", handlePointerMove);
      mapHTMLElement.removeEventListener("pointerleave", handlePointerLeave);
      mapHTMLElement.removeEventListener("contextmenu", handleContextMenu, true);
      stopFollowing?.();
      clickSuppressor.clear();
    };
  }, [editable, mapHTMLElement]);

  // ── Label declutter ───────────────────────────────────────────────
  // Vehicle names on pending waypoints are decluttered against every other map
  // label. The waypoint *numbers* are deliberately left out: they sit inside
  // their own marker, so hiding one would leave an unlabelled dot.
  const { multiLabels, singleLabels } = useMemo(() => {
    // Vehicles sent to the same place share one label: one per vehicle would
    // overlap, and the declutter pass would leave a single name standing.
    const stops = new Map<string, { names: string[]; multi: boolean; at: LabelItem["position"] }>();
    for (const { vehicleId, vehicleName, waypoints } of assignments) {
      if (!vehicleMap.has(vehicleId) || waypoints.length === 0) continue;
      const [lat, lng] = waypoints[0].position;
      const key = groupKey(lat, lng);
      const stop = stops.get(key) ?? { names: [], multi: false, at: [lng, lat] };
      stop.names.push(vehicleName);
      stop.multi ||= waypoints.length > 1;
      stops.set(key, stop);
    }
    const multi: LabelItem[] = [];
    const single: LabelItem[] = [];
    for (const [key, stop] of stops) {
      (stop.multi ? multi : single).push({
        id: `dispatch-${key}`,
        position: stop.at,
        text: joinNames(stop.names),
        size: LABEL_SIZE,
        priority: LABEL_PRIORITY.dispatch,
        pixelOffset: stop.multi ? MULTI_LABEL_OFFSET : SINGLE_LABEL_OFFSET,
      });
    }
    return { multiLabels: multi, singleLabels: single };
  }, [assignments, vehicleMap]);

  const visibleMulti = useVisibleLabels(
    "pending-dispatch-multi-labels",
    multiLabels,
    viewport,
    settledZoom
  );
  const visibleSingle = useVisibleLabels(
    "pending-dispatch-single-labels",
    singleLabels,
    viewport,
    settledZoom
  );

  // ── Shapes ────────────────────────────────────────────────────────
  // What the assignments say, with nothing the pointer can change folded in.
  const shapes = useMemo<Shapes>(() => {
    if (assignments.length === 0) return NO_SHAPES;

    const multiMarkers: BaseMarkerDatum[] = [];
    const multiLines: LineDatum[] = [];
    const singleMarkers: BaseMarkerDatum[] = [];

    for (const assignment of assignments) {
      const vehicle = vehicleMap.get(assignment.vehicleId);
      if (!vehicle || assignment.waypoints.length === 0) continue;

      const isMultiStop = assignment.waypoints.length > 1;

      // Waypoint.position is [lat, lng] — deck.gl wants [lng, lat]
      const positions = assignment.waypoints.map(
        (wp) => [wp.position[1], wp.position[0]] as [number, number]
      );

      if (isMultiStop) {
        for (let i = 1; i < positions.length; i++) {
          multiLines.push({
            path: [positions[i - 1], positions[i]],
            vehicleId: assignment.vehicleId,
          });
        }
        for (let i = 0; i < positions.length; i++) {
          const key = groupKey(positions[i][1], positions[i][0]);
          multiMarkers.push({
            key,
            position: positions[i],
            label: `${i + 1}`,
            index: i + 1,
            isMultiStop: true,
          });
        }
      } else {
        const key = groupKey(positions[0][1], positions[0][0]);
        singleMarkers.push({
          key,
          position: positions[0],
          label: assignment.vehicleName,
          index: 1,
          isMultiStop: false,
        });
      }
    }

    return { multiMarkers, multiLines, singleMarkers };
  }, [assignments, vehicleMap]);

  // ── Render layers ─────────────────────────────────────────────────
  // Geometry and name labels live in separate memos: a label verdict changes
  // whenever anything anywhere on the map moves, and rebuilding the waypoint
  // markers and connecting lines for that would re-upload them for nothing.
  const geometryLayers = useMemo<Layer[]>(() => {
    // A straight line stands in for the road until the route is known.
    const multiLines = shapes.multiLines.filter((line) => !routes.has(line.vehicleId));
    if (shapes.multiMarkers.length === 0 && shapes.singleMarkers.length === 0) return NO_LAYERS;

    // Resolved here, not at module load: resolveMapColor caches its first
    // answer, which at module-eval time predates the stylesheet.
    const drawRgba = resolveMapColor(DRAW_TOKEN);
    const lineRgba = resolveMapColor(DRAW_TOKEN, LINE_ALPHA);
    const hoverRgba = resolveMapColor(HOVER_TOKEN);
    const inkRgba = resolveMapColor(LABEL_TOKEN);

    // The one thing the pointer changes, applied here rather than baked into
    // the shapes above.
    const isEnlarged = (key: string) => editable && (key === hoverKey || key === dragKey);
    const multiMarkers: MarkerDatum[] = shapes.multiMarkers.map((m) => ({
      ...m,
      enlarged: isEnlarged(m.key),
    }));
    const singleMarkers: MarkerDatum[] = shapes.singleMarkers.map((m) => ({
      ...m,
      enlarged: isEnlarged(m.key),
    }));

    const result: Layer[] = [];

    if (routes.size > 0) {
      const line = {
        ...FLAT_ON_GROUND,
        data: [...routes.values()],
        getPath: (path: [number, number][]) => path,
        widthUnits: "pixels" as const,
        jointRounded: true,
        capRounded: true,
        pickable: false,
      };
      result.push(
        new PathLayer<[number, number][]>({
          ...line,
          id: "pending-dispatch-routes-casing",
          getColor: resolveMapColor(CASING_TOKEN, ROUTE_CASING_ALPHA),
          getWidth: ROUTE_CASING_WIDTH_PX,
        }),
        new PathLayer<[number, number][]>({
          ...line,
          id: "pending-dispatch-routes",
          getColor: resolveMapColor(DRAW_TOKEN, ROUTE_ALPHA),
          getWidth: ROUTE_WIDTH_PX,
        })
      );
    }

    // Multi-stop connecting lines
    if (multiLines.length > 0) {
      result.push(
        new PathLayer<LineDatum>({
          id: "pending-dispatch-multi-lines",
          data: multiLines,
          getPath: (d) => d.path,
          getColor: lineRgba,
          getWidth: 1,
          widthUnits: "pixels",
          jointRounded: true,
          capRounded: true,
          pickable: false,
        })
      );
    }

    // Multi-stop numbered markers
    if (multiMarkers.length > 0) {
      result.push(
        new ScatterplotLayer<MarkerDatum>({
          id: "pending-dispatch-multi-markers",
          data: multiMarkers,
          getPosition: (d) => d.position,
          getRadius: (d) => (d.enlarged ? 8 : 6),
          radiusUnits: "pixels",
          getFillColor: (d) => (d.enlarged ? hoverRgba : drawRgba),
          getLineColor: inkRgba,
          getLineWidth: 1.5,
          lineWidthUnits: "pixels",
          stroked: true,
          pickable: false,
          updateTriggers: {
            getRadius: [hoverKey, dragKey, editable],
            getFillColor: [hoverKey, dragKey, editable],
          },
        })
      );
      result.push(
        new TextLayer<MarkerDatum>({
          ...mapLabelProps(10),
          id: "pending-dispatch-multi-numbers",
          data: multiMarkers,
          getPosition: (d) => d.position,
          getText: (d) => d.label,
          getColor: inkRgba,
          getTextAnchor: "middle",
          getAlignmentBaseline: "center",
          pickable: false,
        })
      );
    }

    // Single-waypoint outer ring
    if (singleMarkers.length > 0) {
      result.push(
        new ScatterplotLayer<MarkerDatum>({
          id: "pending-dispatch-single-outer",
          data: singleMarkers,
          getPosition: (d) => d.position,
          getRadius: (d) => (d.enlarged ? 7 : 5),
          radiusUnits: "pixels",
          getFillColor: [0, 0, 0, 0],
          getLineColor: (d) => (d.enlarged ? hoverRgba : drawRgba),
          getLineWidth: 1.5,
          lineWidthUnits: "pixels",
          stroked: true,
          pickable: false,
          updateTriggers: {
            getRadius: [hoverKey, dragKey, editable],
            getLineColor: [hoverKey, dragKey, editable],
          },
        })
      );
      result.push(
        new ScatterplotLayer<MarkerDatum>({
          id: "pending-dispatch-single-inner",
          data: singleMarkers,
          getPosition: (d) => d.position,
          getRadius: (d) => (d.enlarged ? 2.5 : 1.5),
          radiusUnits: "pixels",
          getFillColor: (d) => (d.enlarged ? hoverRgba : drawRgba),
          stroked: false,
          pickable: false,
          updateTriggers: {
            getRadius: [hoverKey, dragKey, editable],
            getFillColor: [hoverKey, dragKey, editable],
          },
        })
      );
    }

    return result.length === 0 ? NO_LAYERS : result;
  }, [shapes, routes, hoverKey, dragKey, editable]);

  const labelLayers = useMemo<Layer[]>(() => {
    // On a plate, like the distances of a route: routes and vehicles cross here.
    const plate = {
      getColor: resolveMapColor(LABEL_TOKEN),
      background: true,
      getBackgroundColor: resolveMapColor("var(--color-popover)", 220),
      backgroundPadding: [6, 3] as [number, number],
    };
    const result: Layer[] = [];

    const multi = multiLabels.filter((label) => visibleMulti.has(label.id));
    if (multi.length > 0) {
      result.push(
        new TextLayer<LabelItem>({
          ...mapLabelProps(LABEL_SIZE),
          id: "pending-dispatch-multi-labels",
          data: multi,
          getPosition: (d) => d.position,
          getText: (d) => d.text,
          ...plate,
          getTextAnchor: "middle",
          getAlignmentBaseline: "bottom",
          getPixelOffset: MULTI_LABEL_OFFSET,
          pickable: false,
        })
      );
    }

    const single = singleLabels.filter((label) => visibleSingle.has(label.id));
    if (single.length > 0) {
      result.push(
        new TextLayer<LabelItem>({
          ...mapLabelProps(LABEL_SIZE),
          id: "pending-dispatch-single-labels",
          data: single,
          getPosition: (d) => d.position,
          getText: (d) => d.text,
          ...plate,
          getTextAnchor: "middle",
          getAlignmentBaseline: "bottom",
          getPixelOffset: SINGLE_LABEL_OFFSET,
          pickable: false,
        })
      );
    }

    return result.length === 0 ? NO_LAYERS : result;
  }, [multiLabels, singleLabels, visibleMulti, visibleSingle]);

  const layers = useMemo(
    () => (labelLayers.length === 0 ? geometryLayers : [...geometryLayers, ...labelLayers]),
    [geometryLayers, labelLayers]
  );

  useRegisterLayers("pending-dispatch", layers);

  return null;
});
