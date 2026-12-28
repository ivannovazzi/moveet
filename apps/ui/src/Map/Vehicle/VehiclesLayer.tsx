import { useEffect, useRef, useState } from "react";
import type { Fleet, VehicleType } from "@/types";
import { vehicleStore } from "../../hooks/vehicleStore";
import { useLayerPublisher } from "../../components/Map/hooks/useDeckLayers";
import { useMapContext } from "../../components/Map/hooks";
import { isPlainClick } from "../../components/Map/pointerPress";
import type { VehicleMark } from "../../lib/conditions";
import { measureCrowding, type Crowding } from "./crowding";
import { densityGate } from "./densityGate";
import { currentMapLight, onMapLight } from "../../components/Map/light";
import {
  DOT_PX,
  VEHICLE_TYPE_COLORS,
  metersPerPixelAt,
  resolveCSSColor,
  vehicleScale,
} from "./vehicleAppearance";
import {
  DOT_CELL_SHARE,
  dotSprite,
  SPRITE_CELL_SHARE,
  VehicleIconAtlasManager,
} from "./vehicleIconAtlas";
import { ICON_DEF_SIZE, MeshInstances, SpriteInstances } from "./vehicleInstances";
import { QueueFit } from "./queueFit";
import {
  DOTS_LAYER_ID,
  VEHICLES_LAYER_ID,
  conditionLayers,
  dispatchLayers,
  highlightLayers,
  meshLayer,
  resolveMarkColors,
  spriteLayer,
  type MarkColors,
  type MarkedVehicle,
  type PickedVehicle,
  type VehicleHandlers,
} from "./vehicleLayers";
import { MESH_VEHICLE_TYPES, VEHICLE_MESHES } from "./vehicleMeshes";
import { nextRepresentation, type Representation } from "./vehicleRenderMode";
import { VehicleStyles, type StyleInputs } from "./vehicleStyles";

export { MESH_PAINTS } from "./vehicleAppearance";

interface VehiclesLayerProps {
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
  /** The vehicles picked for the dispatch that is being put together. */
  dispatchIds?: ReadonlySet<string>;
  /** Buildings are shown: outline the vehicles they hide. */
  seeThrough?: boolean;
  /**
   * The heatmap is what to look at: vehicles step back, except those that are
   * selected, pointed at or picked.
   */
  quiet?: boolean;
}

/**
 * Publish at most this often. Below one 60Hz frame, so a frame that starts a
 * millisecond early is not skipped, and above one 120Hz frame, so fast displays
 * settle at 60 and do not upload twice as often for the same motion. Measured
 * between the times the browser gives its frames: when the callbacks run varies
 * by more than the difference, and a frame after a late one would be skipped.
 */
const PUBLISH_INTERVAL_MS = 12;

/** How long one representation of the fleet takes to give way to the next. */
const FADE_MS = 180;

/** How often the room between vehicles is measured. */
const QUEUES_INTERVAL_MS = 400;
/** For how many vehicles a frame, so that a large fleet is no pause. */
const QUEUES_PER_FRAME = 400;
/** Further out than this a queue is a few pixels long: nothing would fit it. */
const QUEUES_MIN_ZOOM = 14.5;
/** A vehicle in a queue is not drawn shorter than a car this long, in pixels, unless that is its true size. */
const QUEUED_CAR_PX = 7;

/** How much larger the selected vehicle is drawn, as long as it is not at true scale. */
const SELECTED_GROWTH = 0.35;

/** Opacity and size of the vehicles while they step back. */
const QUIET_STRENGTH = 0.45;
const QUIET_DOT = 0.55;
const QUIET_SPRITE = 0.8;

const METERS_PER_DEGREE = 111_320;
/** By index into `MESH_VEHICLE_TYPES`. */
const LENGTHS = MESH_VEHICLE_TYPES.map((type) => VEHICLE_MESHES[type].length);

/** How often the crowding on screen is measured, for the density view's own decision. */
const CROWDING_INTERVAL_MS = 500;

/**
 * Draws the fleet: dots across a city, sprites in its streets, lit 3D meshes
 * close in. One fades into the next.
 *
 * Everything per-frame happens in one animation frame loop and none of it in
 * React. The loop looks up where each vehicle is by now on its way from one
 * update to the next (`VehicleMotion`), writes the visible ones into reused typed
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

  useEffect(() => {
    const { motion } = vehicleStore;
    let lastCount = 0;
    const styles = new VehicleStyles();
    const queues = new QueueFit();
    const dots = new SpriteInstances();
    const sprites = new SpriteInstances();
    const meshes = MESH_VEHICLE_TYPES.map(() => new MeshInstances());

    // Warm the atlas with the default per-type sprites so the icon layer exists
    // (and renders instantly) before the first fleet-colored vehicle arrives.
    for (const [type, color] of Object.entries(VEHICLE_TYPE_COLORS)) {
      atlasManager.register(type, resolveCSSColor(color));
      atlasManager.register(dotSprite(type), resolveCSSColor(color));
    }
    let atlas = atlasManager.build();
    let iconDefs = new Map<string, Float32Array>();
    const spriteKeyOf = (slot: number) =>
      atlasManager.register(vehicleStore.infoAt(slot)?.type || "car", styles.colorOf(slot));
    const dotKeyOf = (slot: number) =>
      atlasManager.register(
        dotSprite(vehicleStore.infoAt(slot)?.type || "car"),
        styles.colorOf(slot)
      );
    /** A row in the atlas, laid out as deck.gl's `instanceIconDefs`. */
    const iconDefOf = (key: string) => {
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
    const dotAt = pickFrom(dots);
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
    // Counts the changes of the vehicles' looks: each representation compares it
    // with what its buffers were written for.
    let revision = 0;
    let moved = false;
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
    let lastPicked: ReadonlySet<string> | undefined;
    let lastInputs: StyleInputs | undefined;
    let lastAggregated = false;
    let crowding: Crowding = { vehicles: 0, perSpot: 0 };
    let lastCrowding = Number.NEGATIVE_INFINITY;
    let lastLight = currentMapLight();
    let lastSeeThrough: boolean | undefined;
    let lastQuiet = false;
    let shown: Representation = "sprites";
    // The representation being left, on its way out.
    let leaving: Representation | null = null;
    let leftAt = 0;
    let lastQueues = Number.NEGATIVE_INFINITY;
    const visible: number[] = [];
    const lengthOf = (slot: number) => LENGTHS[styles.mesh[slot]];

    const render = (frame: number) => {
      rafId = requestAnimationFrame(render);
      const now = performance.now();
      const {
        selectedId,
        hoveredId,
        dispatchIds,
        densityMode,
        seeThrough = false,
        quiet = false,
        ...rest
      } = propsRef.current;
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
        structureChanged = vehicleStore.size !== lastCount || structureChanged;
        lastCount = vehicleStore.size;
        restyled = styles.refresh(vehicleStore, lastInputs as StyleInputs) || restyled;
      } else if (inputsChanged) {
        restyled = styles.refresh(vehicleStore, lastInputs as StyleInputs) || restyled;
      }

      moved = motion.advance(now) || moved;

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
      // Dots, sprites or meshes. Pitch alone can flip this (zoom unchanged), so
      // a change is its own dirty reason; otherwise pitching the camera never
      // triggers a publish.
      const next = nextRepresentation(shown, zoom, mapRef.current.getPitch());
      const light = currentMapLight();

      const isDirty =
        structureChanged ||
        restyled ||
        moved ||
        Math.abs(zoom - lastZoom) > 0.01 ||
        west !== lastWest ||
        south !== lastSouth ||
        east !== lastEast ||
        north !== lastNorth ||
        selectedId !== lastSelected ||
        hoveredId !== lastHovered ||
        dispatchIds !== lastPicked ||
        aggregated !== lastAggregated ||
        light !== lastLight ||
        seeThrough !== lastSeeThrough ||
        quiet !== lastQuiet ||
        leaving !== null ||
        next !== shown;
      if (!isDirty || frame - lastPublish < PUBLISH_INTERVAL_MS) return;

      // While the others step back, who does not is part of the looks.
      const spotlit = selectedId !== lastSelected || hoveredId !== lastHovered;
      const repicked = dispatchIds !== lastPicked;
      if (restyled || quiet !== lastQuiet || (quiet && (spotlit || repicked))) revision++;
      // The first publish has nothing to fade from.
      if (next !== shown && lastPublish !== Number.NEGATIVE_INFINITY) {
        leaving = shown;
        leftAt = now;
      }
      shown = next;
      const faded = leaving === null ? 1 : (now - leftAt) / FADE_MS;
      if (faded >= 1) leaving = null;
      structureChanged = false;
      restyled = false;
      lastPublish = frame;
      lastZoom = zoom;
      lastWest = west;
      lastSouth = south;
      lastEast = east;
      lastNorth = north;
      lastSelected = selectedId;
      lastHovered = hoveredId;
      lastPicked = dispatchIds;
      lastAggregated = aggregated;
      lastLight = light;
      lastSeeThrough = seeThrough;
      lastQuiet = quiet;

      moved = false;
      motion.beginDrawing();
      const slots = vehicleStore.slots;
      const selectedSlot = selectedId === undefined ? -1 : vehicleStore.slotOf(selectedId);
      const hoveredSlot = hoveredId === undefined ? -1 : vehicleStore.slotOf(hoveredId);
      const highlighted: MarkedVehicle[] = [];
      const marked: MarkedVehicle[] = [];
      const picked: MarkedVehicle[] = [];
      const hasPicked = dispatchIds !== undefined && dispatchIds.size > 0;

      // Viewport culling: skip rotation/projection work for vehicles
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

      const drawn = (representation: Representation) =>
        representation === shown || representation === leaving;
      const asDots = drawn("dots");
      const asSprites = drawn("sprites");
      const asMeshes = drawn("meshes");
      if (asDots) dots.begin(slots);
      if (asSprites) sprites.begin(slots);
      if (asMeshes) for (const instances of meshes) instances.begin(slots);

      const latitude = (south + north) / 2;
      const metersPerPixel = metersPerPixelAt(zoom, latitude);
      const lngMeters = METERS_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
      const scales = LENGTHS.map((length) => vehicleScale(length, zoom, metersPerPixel));
      const leastScale = (QUEUED_CAR_PX * metersPerPixel) / LENGTHS[0];
      // At true scale nothing overlaps.
      const isEnlarged = zoom >= QUEUES_MIN_ZOOM && scales.some((scale) => scale > 1);
      const measureQueues =
        isEnlarged && !queues.isMeasuring && now - lastQueues >= QUEUES_INTERVAL_MS;
      visible.length = 0;

      for (let slot = 0; slot < slots && !aggregated; slot++) {
        const info = vehicleStore.infoAt(slot);
        if (!info || styles.hidden[slot]) continue;
        if (vehicleStore.lat[slot] === 0 && vehicleStore.lng[slot] === 0) continue; // not placed yet
        if (!motion.locate(slot)) continue;
        const lat = motion.at[0];
        const lng = motion.at[1];
        const isSelected = slot === selectedSlot;
        const isHovered = slot === hoveredSlot;
        const isPicked = hasPicked && dispatchIds.has(info.id);
        const stepsBack = quiet && !isSelected && !isHovered && !isPicked;
        if (
          cull &&
          !isSelected &&
          !isHovered &&
          (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat)
        ) {
          continue;
        }

        motion.turn(slot);
        const heading = motion.at[2];
        // The front bumper stays where it is at any size. Drawn larger around its
        // middle, a vehicle would stand over the stop line, and in the one it
        // queues behind.
        const type = styles.mesh[slot];
        let scale = isEnlarged ? queues.scale(slot, scales[type], leastScale) : scales[type];
        // Larger than its neighbours where they are all larger than life.
        if (isSelected) scale += SELECTED_GROWTH * Math.min(scale, scales[type] - 1);
        const length = shown === "dots" ? 0 : LENGTHS[type] * scale;
        let drawnLat = lat;
        let drawnLng = lng;
        if (length > 0) {
          const course = (heading * Math.PI) / 180;
          const back = length / 2 - vehicleStore.bumper[slot];
          drawnLat -= (Math.cos(course) * back) / METERS_PER_DEGREE;
          drawnLng -= (Math.sin(course) * back) / lngMeters;
        }
        if (measureQueues) visible.push(slot);
        // Heading is compass degrees (0 = north, CW); both deck.gl's icon
        // rotation and the mesh's yaw turn CCW, so the same negated value
        // drives either representation.
        if (asDots) {
          const px = stepsBack ? DOT_PX * QUIET_DOT : DOT_PX;
          dots.add(slot, drawnLng, drawnLat, 0, px / DOT_CELL_SHARE);
        }
        if (asSprites) {
          const px = ((stepsBack ? QUIET_SPRITE : 1) * LENGTHS[type] * scale) / metersPerPixel;
          sprites.add(slot, drawnLng, drawnLat, -heading, px / SPRITE_CELL_SHARE);
        }
        if (asMeshes) meshes[type].add(slot, drawnLng, drawnLat, -heading, scale);

        const mark = styles.mark[slot] as VehicleMark;
        if (isSelected || isHovered || isPicked || mark !== 0) {
          const datum: MarkedVehicle = {
            id: info.id,
            position: [drawnLng, drawnLat],
            isSelected,
            isHovered,
            mark,
            size: shown === "dots" ? DOT_PX : length / metersPerPixel,
          };
          if (isSelected || isHovered) highlighted.push(datum);
          if (mark !== 0) marked.push(datum);
          if (isPicked) picked.push(datum);
        }
      }

      if (measureQueues) {
        lastQueues = now;
        queues.begin(
          vehicleStore,
          visible,
          Math.max(...LENGTHS.map((length, i) => length * scales[i]))
        );
      }
      if (queues.isMeasuring) queues.measure(QUEUES_PER_FRAME, lengthOf);

      const strengthOf = (slot: number) => {
        if (!quiet || slot === selectedSlot || slot === hoveredSlot) return 1;
        const id = vehicleStore.infoAt(slot)?.id;
        return hasPicked && id !== undefined && dispatchIds.has(id) ? 1 : QUIET_STRENGTH;
      };
      // Resolved on the first publish, when the stylesheet is applied.
      markColors ??= resolveMarkColors();
      const layers = [
        ...dispatchLayers(picked, markColors),
        ...highlightLayers(highlighted, markColors),
        ...conditionLayers(marked, markColors),
      ];

      const drawSprites = (representation: "dots" | "sprites", opacity: number) => {
        const instances = representation === "dots" ? dots : sprites;
        const keyOf = representation === "dots" ? dotKeyOf : spriteKeyOf;
        // Rebuild the atlas only when a new (type, color) combo appeared
        if (instances.needsLooks(revision)) {
          for (let i = 0; i < instances.count; i++) keyOf(instances.slots[i]);
        }
        if (atlasManager.isDirty) {
          atlas = atlasManager.build();
          iconDefs = new Map();
          revision++;
        }
        const data = instances.data(styles, revision, (slot) => iconDefOf(keyOf(slot)), strengthOf);
        const [id, at, shrunk] =
          representation === "dots"
            ? ([DOTS_LAYER_ID, dotAt, QUIET_DOT] as const)
            : ([VEHICLES_LAYER_ID, spriteAt, QUIET_SPRITE] as const);
        // Those that step back are no harder to click.
        const hitGrowth = quiet ? 1 / shrunk : 1;
        layers.push(spriteLayer(id, data, atlas, opacity, at, handlers, hitGrowth));
      };
      const drawMeshes = (opacity: number) => {
        // One mesh layer per vehicle type present: a mesh layer draws a single
        // geometry, so the five shapes cost five instanced draw calls rather
        // than one, and a fleet of nothing but cars still issues one call.
        const look = { opacity, light, seeThrough };
        MESH_VEHICLE_TYPES.forEach((type, i) => {
          if (meshes[i].count === 0) return;
          const data = meshes[i].data(styles, revision);
          layers.push(meshLayer(type, data, look, meshAt[i], handlers));
        });
      };
      // The new representation is there at once and the old one fades off it, so
      // that no vehicle is ever half transparent in between.
      for (const representation of [shown, leaving]) {
        if (representation === null) continue;
        const opacity = representation === leaving ? 1 - faded : 1;
        if (representation === "meshes") drawMeshes(opacity);
        else drawSprites(representation, opacity);
      }
      publish(layers);
    };

    // The loop reads the light every frame; this keeps it following the clock.
    const stopLight = onMapLight(() => {});
    rafId = requestAnimationFrame(render);
    return () => {
      stopLight();
      cancelAnimationFrame(rafId);
      densityGate.reset();
    };
  }, [atlasManager, publish]);

  // Render nothing: the layers go to the map through `publish`.
  return null;
}
