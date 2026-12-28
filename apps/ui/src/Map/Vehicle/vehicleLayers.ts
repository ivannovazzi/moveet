/**
 * The deck.gl layers the fleet is drawn with. Built anew for every publish,
 * which is how deck.gl takes updates; the GPU state behind them carries over by
 * layer id.
 */
import type { GetPickingInfoParams, Layer } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { ShaderModule } from "@luma.gl/shadertools";
import type { MapLight } from "../../components/Map/light";
import { resolveMapColor } from "../../lib/mapColor";
import { MARK_PARKED, type VehicleMark } from "../../lib/conditions";
import { LABEL_TOKEN, mapLabelProps } from "../../lib/mapLabels";
import type { VehicleAtlas } from "./vehicleIconAtlas";
import type { BinaryData } from "./vehicleInstances";
import {
  VehicleMeshLayer,
  withVehicle,
  type PassParams,
  type PickedVehicle,
  type VehicleAt,
} from "./VehicleMeshLayer";
import { VEHICLE_MESHES } from "./vehicleMeshes";

export type { PickedVehicle };

/** Selection shares the route's blue so vehicle and route read as one object. */
const SELECTED_TOKEN = "var(--color-route-selected)";
const SELECTED_FILL_ALPHA = 165;
const SELECTED_HALO_ALPHA = 70;
/** Hover is the shared interaction amber, distinct from the selection blue. */
const HOVER_TOKEN = "var(--color-overlay-hover)";
const HOVER_STROKE_ALPHA = 255;
const HOVER_BG_ALPHA = 34;
/**
 * Conditions: an amber ring for "a condition holds this vehicle", the same
 * amber the fault tags use; a parked vehicle also carries a "P" badge, since
 * a stopped vehicle otherwise looks like any idle one.
 */
const CONDITION_TOKEN = "var(--color-overlay-warning)";
const CONDITION_RING_ALPHA = 230;
const PARKED_BADGE_ALPHA = 235;
/** Picked for a dispatch: the colour its stops are drawn in. */
const DISPATCH_TOKEN = "var(--color-overlay-draw)";

/** The sprites' layer id, and the prefix of the dots' and the per-type mesh layers'. */
export const VEHICLES_LAYER_ID = "vehicles";
export const DOTS_LAYER_ID = `${VEHICLES_LAYER_ID}-dots`;

/** Whether a layer draws vehicles themselves, as dots, sprites or meshes. */
export function isVehicleLayer(id: string | undefined): boolean {
  return (
    id === VEHICLES_LAYER_ID ||
    id === DOTS_LAYER_ID ||
    (id?.startsWith(`${VEHICLES_LAYER_ID}-mesh-`) ?? false)
  );
}

export interface VehicleHandlers {
  onClick: (info: { object?: PickedVehicle }, event?: { srcEvent?: object }) => boolean;
  onHover: (info: { object?: PickedVehicle }) => void;
}

interface VehicleLayerProps {
  vehicleAt: VehicleAt;
}

interface VehicleSpriteLayerProps extends VehicleLayerProps {
  /** How much larger than drawn a vehicle is for the pointer. */
  hitGrowth: number;
}

type HitUniforms = {
  growth: number;
};
const hitModule = {
  name: "hit",
  vs: `\
layout(std140) uniform hitUniforms {
  float growth;
} hit;
`,
  uniformTypes: { growth: "f32" },
} as const satisfies ShaderModule<HitUniforms, HitUniforms>;

class VehicleSpriteLayer extends IconLayer<PickedVehicle, VehicleSpriteLayerProps> {
  static layerName = "VehicleSpriteLayer";

  getShaders() {
    const base = super.getShaders();
    return {
      ...base,
      modules: [...base.modules, hitModule],
      inject: { ...base.inject, "vs:DECKGL_FILTER_SIZE": "size *= hit.growth;" },
    };
  }

  draw(params: Parameters<IconLayer["draw"]>[0] & PassParams): void {
    const picks = params.shaderModuleProps?.picking?.isActive;
    this.state.model?.shaderInputs.setProps({ hit: { growth: picks ? this.props.hitGrowth : 1 } });
    super.draw(params);
  }

  getPickingInfo(params: GetPickingInfoParams) {
    return withVehicle(super.getPickingInfo(params), this.props.vehicleAt);
  }
}

/**
 * Nothing on the map hides a vehicle: seen through a building, a sprite is still
 * the thing to look at.
 */
const OVER_EVERYTHING = { depthWriteEnabled: false, depthCompare: "always" } as const;

export function spriteLayer(
  id: typeof VEHICLES_LAYER_ID | typeof DOTS_LAYER_ID,
  data: BinaryData,
  atlas: VehicleAtlas,
  opacity: number,
  vehicleAt: VehicleAt,
  handlers: VehicleHandlers,
  hitGrowth = 1
): Layer {
  return new VehicleSpriteLayer({
    id,
    data,
    iconAtlas: atlas.iconAtlas,
    iconMapping: atlas.iconMapping,
    opacity,
    sizeUnits: "pixels",
    billboard: false,
    parameters: OVER_EVERYTHING,
    pickable: opacity === 1,
    vehicleAt,
    hitGrowth,
    onClick: handlers.onClick,
    // Hover feedback is the ring below (via onHover and hoveredId), not
    // autoHighlight, which would stack a second treatment.
    onHover: handlers.onHover,
  });
}

export function meshLayer(
  type: string,
  data: BinaryData,
  look: { opacity: number; light: MapLight; seeThrough: boolean },
  vehicleAt: VehicleAt,
  handlers: VehicleHandlers
): Layer {
  return new VehicleMeshLayer({
    id: `${VEHICLES_LAYER_ID}-mesh-${type}`,
    data,
    mesh: VEHICLE_MESHES[type],
    ...look,
    pickable: look.opacity === 1,
    vehicleAt,
    onClick: handlers.onClick,
    onHover: handlers.onHover,
  });
}

/** A vehicle that carries more than its own body: a ring, a halo, a badge. */
export interface MarkedVehicle {
  id: string;
  /** [lng, lat] */
  position: [number, number];
  isSelected: boolean;
  isHovered: boolean;
  /** Condition mark (0 none, 1 condition, 2 parked). */
  mark: VehicleMark;
  /** How long it is drawn, in pixels. Rings are sized to clear it. */
  size: number;
}

/** Pixels from a vehicle's ends to the ring around it. */
const RING_CLEARANCE = 5;
const ringRadius = (d: MarkedVehicle) => d.size / 2 + RING_CLEARANCE;

/** Colours of the rings and badges. Reads computed style: resolve once, not per frame. */
export function resolveMarkColors() {
  return {
    // A pale ring round a dark disc. The selection's blue is also that of its
    // route and of every bus: in a blue ring, on a blue line, a bus was gone.
    selectedStroke: resolveMapColor(LABEL_TOKEN),
    selectedFill: resolveMapColor("var(--color-map-casing)", SELECTED_FILL_ALPHA),
    selectedHalo: resolveMapColor(SELECTED_TOKEN, SELECTED_HALO_ALPHA),
    hoverStroke: resolveMapColor(HOVER_TOKEN, HOVER_STROKE_ALPHA),
    hoverBg: resolveMapColor(HOVER_TOKEN, HOVER_BG_ALPHA),
    condition: resolveMapColor(CONDITION_TOKEN, CONDITION_RING_ALPHA),
    parkedBadge: resolveMapColor(CONDITION_TOKEN, PARKED_BADGE_ALPHA),
    dispatchRing: resolveMapColor(DISPATCH_TOKEN),
    dispatchFill: resolveMapColor("var(--color-map-casing)", SELECTED_FILL_ALPHA),
    badgeInk: resolveMapColor("var(--color-map-casing)"),
    label: resolveMapColor(LABEL_TOKEN),
  };
}

export type MarkColors = ReturnType<typeof resolveMarkColors>;

/** Halo and ring under the selected and hovered vehicles. */
export function highlightLayers(highlighted: MarkedVehicle[], colors: MarkColors): Layer[] {
  const ringKey = highlighted.map((d) => `${d.id}:${d.isSelected}`).join("|");
  return [
    // Wide soft disc behind the selected vehicle only: findable at any zoom
    // without a heavier ring competing with the sprite.
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-selection-halo",
      data: highlighted.filter((d) => d.isSelected),
      getPosition: (d) => d.position,
      getFillColor: colors.selectedHalo,
      getRadius: (d) => ringRadius(d) + 7,
      radiusUnits: "pixels",
      stroked: false,
      pickable: false,
    }),
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-highlight-ring",
      data: highlighted,
      getPosition: (d) => d.position,
      getFillColor: (d) => (d.isSelected ? colors.selectedFill : colors.hoverBg),
      getLineColor: (d) => (d.isSelected ? colors.selectedStroke : colors.hoverStroke),
      getRadius: ringRadius,
      getLineWidth: (d) => (d.isSelected ? 2.5 : 1.75),
      radiusUnits: "pixels",
      lineWidthUnits: "pixels",
      stroked: true,
      pickable: false,
      updateTriggers: {
        getFillColor: ringKey,
        getLineColor: ringKey,
        getRadius: ringKey,
        getLineWidth: ringKey,
      },
      // No colour or radius transitions: with new data every frame they would
      // start over each time, and never get to the end on a moving vehicle.
    }),
  ];
}

/**
 * A ring round every vehicle picked for the dispatch.
 */
export function dispatchLayers(picked: MarkedVehicle[], colors: MarkColors): Layer[] {
  if (picked.length === 0) return [];
  return [
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-dispatch-ring",
      data: picked,
      getPosition: (d) => d.position,
      // Round the selection's or the hover's ring, not under it: the pointer is
      // still on the vehicle when a click has added it.
      getRadius: (d) => ringRadius(d) + (d.isHovered || d.isSelected ? 4 : 0),
      radiusUnits: "pixels",
      // A dark disc, as under the selection: the ring's blue is also a bus's.
      getFillColor: colors.dispatchFill,
      getLineColor: colors.dispatchRing,
      getLineWidth: 2.5,
      lineWidthUnits: "pixels",
      stroked: true,
      pickable: false,
    }),
  ];
}

/**
 * Condition ring and parked badge. Built from the marked subset only, so a run
 * without conditions adds no layers and no per-vehicle work.
 */
export function conditionLayers(marked: MarkedVehicle[], colors: MarkColors): Layer[] {
  if (marked.length === 0) return [];
  const parked = marked.filter((d) => d.mark === MARK_PARKED);
  const layers: Layer[] = [
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-condition-ring",
      data: marked,
      getPosition: (d) => d.position,
      // Outside the selection ring (0.95), so both read at once.
      getRadius: (d) => ringRadius(d) + 4,
      radiusUnits: "pixels",
      getLineColor: colors.condition,
      getLineWidth: (d) => (d.mark === MARK_PARKED ? 2.5 : 1.5),
      lineWidthUnits: "pixels",
      stroked: true,
      filled: false,
      pickable: false,
    }),
  ];
  if (parked.length > 0) {
    layers.push(
      new TextLayer<MarkedVehicle>({
        ...mapLabelProps(10),
        id: "vehicle-parked-badge",
        data: parked,
        getPosition: (d) => d.position,
        getText: () => "P",
        // Ink in the casing colour, so the shared halo melts into the glyph.
        getColor: colors.badgeInk,
        background: true,
        getBackgroundColor: colors.parkedBadge,
        backgroundPadding: [3, 1, 3, 1],
        getPixelOffset: (d) => [ringRadius(d), -ringRadius(d)],
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        pickable: false,
      })
    );
  }
  return layers;
}
