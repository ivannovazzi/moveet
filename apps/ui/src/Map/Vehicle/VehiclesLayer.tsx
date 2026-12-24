import { useEffect, useRef, useState } from "react";
import type { Fleet, VehicleType } from "@/types";
import { vehicleStore } from "../../hooks/vehicleStore";
import { useLayerPublisher } from "../../components/Map/hooks/useDeckLayers";
import { useMapContext } from "../../components/Map/hooks";
import { isPlainClick } from "../../components/Map/pointerPress";
import type { VehicleMark } from "../../lib/conditions";
import { measureCrowding, type Crowding } from "./crowding";
import { densityGate } from "./densityGate";
import {
  MIN_SIZE_PX,
  VEHICLE_TYPE_COLORS,
  iconSizeForZoom,
  meshPxForZoom,
  meshSizeScaleForZoom,
  metersPerPixelAt,
  resolveCSSColor,
} from "./vehicleAppearance";
import { VehicleIconAtlasManager } from "./vehicleIconAtlas";
import { ICON_DEF_SIZE, MeshInstances, SpriteInstances } from "./vehicleInstances";
import {
  VEHICLES_LAYER_ID,
  conditionLayers,
  highlightLayers,
  meshLayer,
  resolveMarkColors,
  spriteLayer,
  type MarkColors,
  type MarkedVehicle,
  type PickedVehicle,
  type VehicleHandlers,
} from "./vehicleLayers";
import { MESH_VEHICLE_TYPES } from "./vehicleMeshes";
import { VehicleMotion } from "./vehicleMotion";
import { nextUse3D } from "./vehicleRenderMode";
import { VehicleStyles, type StyleInputs } from "./vehicleStyles";

export { MESH_PAINTS, MIN_MESH_PX } from "./vehicleAppearance";

interface VehiclesLayerProps {
  scale: number;
  vehicleFleetMap: Map<string, Fleet>;
  hiddenFleetIds: Set<string>;
  hiddenVehicleTypes: Set<VehicleType>;
  selectedId?: string;
  hoveredId?: string;
  onClick: (id: string) => void;
  /** Canvas hover — mirrors the sidebar list's hover state (undefined = none). */
  onHover?: (id: string | undefined) => void;
  /**
   * The user's "Density" visibility toggle: true or false once they pressed it,
   * undefined to let the map decide by zoom and crowding (see `densityGate`).
   */
  densityMode?: boolean;
  /**
   * Whether sprites respond to map clicks. Defaults to true. Set false when
   * another interaction owns map clicks (e.g. placing a job's pickup): a sprite
   * pick returns true and would otherwise swallow the map-level click, so a
   * point landing on a vehicle would silently do nothing.
   */
  selectable?: boolean;
  /**
   * vehicleId -> condition mark (1 under a condition, 2 parked), from App's
   * condition membership. Read through a ref: a new map is one dirty check in
   * the loop and a re-publish, never a restart of it.
   */
  conditionMarks?: ReadonlyMap<string, VehicleMark>;
}

/**
 * Publish at most this often. Below one 60Hz frame, so a frame that starts a
 * millisecond early is not skipped, and above one 120Hz frame, so fast displays
 * settle at 60 and do not upload twice as often for the same motion.
 */
const PUBLISH_INTERVAL_MS = 12;

/** How often the crowding on screen is measured, for the density view's own decision. */
const CROWDING_INTERVAL_MS = 500;

/**
 * Draws the fleet: sprites, or lit 3D meshes close in.
 *
 * Everything per-frame happens in one animation frame loop and none of it in
 * React. The loop reads the vehicle store's columns, interpolates each vehicle
 * between updates (`VehicleMotion`), writes the visible ones into reused typed
 * arrays (`SpriteInstances`, `MeshInstances`) and hands the layers straight to
 * deck.gl. Props are read through refs, so changing one never restarts it.
 *
 * Each vehicle renders as a detailed top-down sprite (car, truck, bus,
 * motorcycle, ambulance) tinted with its fleet color and rotated by heading.
 * Sprites live in a lazily-built canvas atlas (see vehicleIconAtlas.ts).
 */
export default function VehiclesLayer(props: VehiclesLayerProps) {
  const map = useMapContext();
  const publish = useLayerPublisher(VEHICLES_LAYER_ID);

  const propsRef = useRef(props);
  propsRef.current = props;
  const mapRef = useRef(map);
  mapRef.current = map;

  const [atlasManager] = useState(() => new VehicleIconAtlasManager());
  // Set when the tab regains focus: the rAF loop is paused while hidden, so the
  // next batch of updates is applied as a snap (not animated) to avoid a glide
  // from the stale pre-hidden position to the current one.
  const forceSnapRef = useRef(false);

  useEffect(() => {
    const motion = new VehicleMotion();
    const styles = new VehicleStyles();
    const sprites = new SpriteInstances();
    const meshes = MESH_VEHICLE_TYPES.map(() => new MeshInstances());

    // Warm the atlas with the default per-type sprites so the icon layer exists
    // (and renders instantly) before the first fleet-colored vehicle arrives.
    for (const [type, color] of Object.entries(VEHICLE_TYPE_COLORS)) {
      atlasManager.register(type, resolveCSSColor(color));
    }
    let atlas = atlasManager.build();
    let iconDefs = new Map<string, Float32Array>();
    const iconKeyOf = (slot: number) =>
      atlasManager.register(vehicleStore.infoAt(slot)?.type || "car", styles.colorOf(slot));
    /** A vehicle's row in the atlas, laid out as deck.gl's `instanceIconDefs`. */
    const iconDefOf = (slot: number) => {
      const key = iconKeyOf(slot);
      let def = iconDefs.get(key);
      if (!def) {
        def = new Float32Array(ICON_DEF_SIZE); // centred anchor, no mask
        const { x, y, width, height } = atlas.iconMapping[key];
        def.set([x, y, width, height], 2);
        iconDefs.set(key, def);
      }
      return def;
    };

    const pickFrom = (instances: { slots: Int32Array }) => {
      return (index: number): PickedVehicle | undefined =>
        vehicleStore.infoAt(instances.slots[index]);
    };
    const spriteAt = pickFrom(sprites);
    const meshAt = meshes.map(pickFrom);
    const handlers: VehicleHandlers = {
      onClick: ({ object }, event) => {
        const { selectable = true, onClick } = propsRef.current;
        if (!isPlainClick(event)) return false;
        // Not handled: the click falls through to DeckGL's map-level onClick, so
        // a modal point-picking mode still receives a point that lands on a sprite.
        if (!selectable || !object) return false;
        onClick(object.id);
        return true; // mark handled so DeckGL.onClick (clearMap) doesn't fire
      },
      // Mirrors sidebar list hover so mousing over a vehicle on the canvas
      // highlights it the same way as in the list.
      // While a click would place a point instead, nothing is offered for picking.
      onHover: ({ object }) => {
        const { selectable = true, onHover } = propsRef.current;
        onHover?.(selectable ? object?.id : undefined);
      },
    };

    let rafId: number;
    let markColors: MarkColors | undefined;
    // Sticky change flags: they survive throttled frames, so a removal isn't
    // dropped when the publish gate skips the frame it was detected on.
    let structureChanged = false;
    let restyled = false;
    // What the last publish showed, to skip publishing the same picture again
    // (e.g. a stationary fleet still streaming position updates).
    let lastPublish = Number.NEGATIVE_INFINITY;
    let lastVersion = -1;
    let lastZoom = -1;
    let lastWest = 0;
    let lastSouth = 0;
    let lastEast = 0;
    let lastNorth = 0;
    let lastSelected: string | undefined;
    let lastHovered: string | undefined;
    let lastInputs: StyleInputs | undefined;
    let lastAggregated = false;
    let crowding: Crowding = { vehicles: 0, perSpot: 0 };
    let lastCrowding = Number.NEGATIVE_INFINITY;
    let use3D = false;

    const render = () => {
      rafId = requestAnimationFrame(render);
      const now = performance.now();
      const { selectedId, hoveredId, densityMode, ...rest } = propsRef.current;
      const zoom = mapRef.current.getZoom();
      const version = vehicleStore.getVersion();

      const inputsChanged =
        !lastInputs ||
        lastInputs.fleets !== rest.vehicleFleetMap ||
        lastInputs.hiddenFleets !== rest.hiddenFleetIds ||
        lastInputs.hiddenTypes !== rest.hiddenVehicleTypes ||
        lastInputs.marks !== rest.conditionMarks;
      if (inputsChanged) {
        lastInputs = {
          fleets: rest.vehicleFleetMap,
          hiddenFleets: rest.hiddenFleetIds,
          hiddenTypes: rest.hiddenVehicleTypes,
          marks: rest.conditionMarks,
        };
      }
      if (version !== lastVersion) {
        lastVersion = version;
        structureChanged =
          motion.apply(vehicleStore, now, forceSnapRef.current) || structureChanged;
        // Consumed once per applied batch.
        forceSnapRef.current = false;
        restyled = styles.refresh(vehicleStore, lastInputs as StyleInputs) || restyled;
      } else if (inputsChanged) {
        restyled = styles.refresh(vehicleStore, lastInputs as StyleInputs) || restyled;
      }

      // Viewport bounds, used both as a rebuild trigger (panning must reveal
      // culled vehicles) and for the culling test below.
      const [[west, south], [east, north]] = mapRef.current.getBoundingBox();
      // While the density plate stands in for the fleet this layer draws
      // nothing. Motion above is kept up, so coming back to sprites resumes
      // mid-motion and does not jump.
      // Whether the sprites pile up only matters while nobody has decided.
      if (densityMode === undefined && now - lastCrowding >= CROWDING_INTERVAL_MS) {
        lastCrowding = now;
        crowding = measureCrowding(vehicleStore, styles.hidden, { west, south, east, north }, zoom);
      }
      const aggregated = densityGate.update(densityMode, zoom, vehicleStore.size, crowding);
      // Sprites or meshes. Pitch alone can flip this (zoom unchanged), so a
      // change is its own dirty reason; otherwise pitching the camera never
      // triggers a publish.
      const nextIs3D = nextUse3D(use3D, zoom, mapRef.current.getPitch());

      const isDirty =
        structureChanged ||
        restyled ||
        now < motion.movingUntil ||
        Math.abs(zoom - lastZoom) > 0.01 ||
        west !== lastWest ||
        south !== lastSouth ||
        east !== lastEast ||
        north !== lastNorth ||
        selectedId !== lastSelected ||
        hoveredId !== lastHovered ||
        aggregated !== lastAggregated ||
        nextIs3D !== use3D;
      if (!isDirty || now - lastPublish < PUBLISH_INTERVAL_MS) return;

      // Coming back from the other representation, whose publishes consumed
      // the restyle flag, the buffers here may hold stale looks.
      const looksChanged = restyled || nextIs3D !== use3D || aggregated !== lastAggregated;
      structureChanged = false;
      restyled = false;
      lastPublish = now;
      lastZoom = zoom;
      lastWest = west;
      lastSouth = south;
      lastEast = east;
      lastNorth = north;
      lastSelected = selectedId;
      lastHovered = hoveredId;
      lastAggregated = aggregated;
      use3D = nextIs3D;

      const slots = vehicleStore.slots;
      const selectedSlot = selectedId === undefined ? -1 : vehicleStore.slotOf(selectedId);
      const hoveredSlot = hoveredId === undefined ? -1 : vehicleStore.slotOf(hoveredId);
      const highlighted: MarkedVehicle[] = [];
      const marked: MarkedVehicle[] = [];

      // Viewport culling: skip interpolation/projection work for vehicles
      // well outside the current viewport. A 25% margin keeps vehicles near
      // the edges (and their enter animations) intact while panning. Skipped
      // when bounds are degenerate (no viewport yet, e.g. in tests).
      const cull = east - west > 1e-9 && north - south > 1e-9;
      const marginLng = (east - west) * 0.25;
      const marginLat = (north - south) * 0.25;
      const minLng = west - marginLng;
      const maxLng = east + marginLng;
      const minLat = south - marginLat;
      const maxLat = north + marginLat;

      if (use3D) for (const instances of meshes) instances.begin(slots);
      else sprites.begin(slots);

      for (let slot = 0; slot < slots && !aggregated; slot++) {
        const info = vehicleStore.infoAt(slot);
        if (!info || styles.hidden[slot]) continue;
        const lat = vehicleStore.lat[slot];
        const lng = vehicleStore.lng[slot];
        if (lat === 0 && lng === 0) continue; // not placed yet
        const isSelected = slot === selectedSlot;
        const isHovered = slot === hoveredSlot;
        if (
          cull &&
          !isSelected &&
          !isHovered &&
          (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat)
        ) {
          continue;
        }

        motion.sample(slot, now);
        const [drawnLat, drawnLng, heading] = motion.at;
        // Heading is compass degrees (0 = north, CW); both deck.gl's icon
        // rotation and the mesh's yaw turn CCW, so the same negated value
        // drives either representation.
        const instances = use3D ? meshes[styles.mesh[slot]] : sprites;
        instances.add(slot, drawnLng, drawnLat, -heading);

        const mark = styles.mark[slot] as VehicleMark;
        if (isSelected || isHovered || mark !== 0) {
          const datum: MarkedVehicle = {
            id: info.id,
            position: [drawnLng, drawnLat],
            isSelected,
            isHovered,
            mark,
          };
          if (isSelected || isHovered) highlighted.push(datum);
          if (mark !== 0) marked.push(datum);
        }
      }

      const iconPx = iconSizeForZoom(zoom);
      const metersPerPixel = metersPerPixelAt(zoom, (south + north) / 2);
      // Base size the selection/hover rings scale from: the sprite size, or the
      // mesh's on-screen length in 3D so a ring hugs a 14px model rather than
      // circling empty road sized for a 24px sprite.
      const ringSize = use3D ? Math.max(meshPxForZoom(metersPerPixel), MIN_SIZE_PX) : iconPx;
      // Resolved on the first publish, when the stylesheet is applied.
      markColors ??= resolveMarkColors();
      const layers = [
        ...highlightLayers(highlighted, ringSize, markColors),
        ...conditionLayers(marked, ringSize, markColors),
      ];

      if (use3D) {
        // One mesh layer per vehicle type present: a mesh layer draws a single
        // geometry, so the five shapes cost five instanced draw calls rather
        // than one, and a fleet of nothing but cars still issues one call.
        const sizeScale = meshSizeScaleForZoom(metersPerPixel);
        MESH_VEHICLE_TYPES.forEach((type, i) => {
          if (meshes[i].count === 0) return;
          const data = meshes[i].data(styles, looksChanged);
          layers.push(meshLayer(type, data, sizeScale, meshAt[i], handlers));
        });
      } else {
        // Rebuild the sprite atlas only when a new (type, color) combo appeared
        if (looksChanged || sprites.isReordered) {
          for (let i = 0; i < sprites.count; i++) iconKeyOf(sprites.slots[i]);
        }
        const atlasGrew = atlasManager.isDirty;
        if (atlasGrew) {
          atlas = atlasManager.build();
          iconDefs = new Map();
        }
        const data = sprites.data(styles, looksChanged || atlasGrew, iconDefOf);
        layers.push(spriteLayer(data, atlas, iconPx, spriteAt, handlers));
      }
      publish(layers);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      densityGate.reset();
    };
  }, [atlasManager, publish]);

  // While the tab is hidden the browser pauses requestAnimationFrame, so the
  // interpolation state goes stale and WS updates queue up. On refocus, snap the
  // next applied batch to the true positions instead of animating a fly-across.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") forceSnapRef.current = true;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Render nothing: the layers go to the map through `publish`.
  return null;
}
