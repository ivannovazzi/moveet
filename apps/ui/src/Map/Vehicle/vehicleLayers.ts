/**
 * The deck.gl layers the fleet is drawn with. Built anew for every publish,
 * which is how deck.gl takes updates; the GPU state behind them carries over by
 * layer id.
 */
import type { GetPickingInfoParams, Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { resolveMapColor } from "../../lib/mapColor";
import { MARK_PARKED, type VehicleMark } from "../../lib/conditions";
import { LABEL_TOKEN, mapLabelProps } from "../../lib/mapLabels";
import type { VehicleAtlas } from "./vehicleIconAtlas";
import type { BinaryData } from "./vehicleInstances";
import { VEHICLE_MESHES } from "./vehicleMeshes";

/** Selection shares the route's blue so vehicle and route read as one object. */
const SELECTED_TOKEN = "var(--color-route-selected)";
const SELECTED_FILL_ALPHA = 70;
const SELECTED_HALO_ALPHA = 38;
/** Hover is the shared interaction amber, distinct from the selection blue. */
const HOVER_TOKEN = "var(--color-overlay-hover)";
const HOVER_STROKE_ALPHA = 255;
const HOVER_BG_ALPHA = 40;
/**
 * Conditions: an amber ring for "a condition holds this vehicle", the same
 * amber the fault tags use; a parked vehicle also carries a "P" badge, since
 * a stopped vehicle otherwise looks like any idle one.
 */
const CONDITION_TOKEN = "var(--color-overlay-warning)";
const CONDITION_RING_ALPHA = 230;
const PARKED_BADGE_ALPHA = 235;

/** The sprites' layer id, and the prefix of the per-type mesh layers'. */
export const VEHICLES_LAYER_ID = "vehicles";

/** Whether a layer draws vehicles themselves, as sprites or meshes. */
export function isVehicleLayer(id: string | undefined): boolean {
  return id === VEHICLES_LAYER_ID || (id?.startsWith(`${VEHICLES_LAYER_ID}-mesh-`) ?? false);
}

/** What a pick of a vehicle carries as its `object`. */
export interface PickedVehicle {
  id: string;
}

export interface VehicleHandlers {
  onClick: (info: { object?: PickedVehicle }, event?: { srcEvent?: object }) => boolean;
  onHover: (info: { object?: PickedVehicle }) => void;
}

/** Looks up the vehicle drawn at an instance index. */
type VehicleAt = (index: number) => PickedVehicle | undefined;
interface VehicleLayerProps {
  vehicleAt: VehicleAt;
}

/** Binary data has no objects for deck.gl to find, so name the vehicle here. */
function withVehicle(info: PickingInfo, vehicleAt: VehicleAt): PickingInfo<PickedVehicle> {
  info.object = info.index >= 0 ? vehicleAt(info.index) : undefined;
  return info;
}

class VehicleSpriteLayer extends IconLayer<PickedVehicle, VehicleLayerProps> {
  static layerName = "VehicleSpriteLayer";

  getPickingInfo(params: GetPickingInfoParams) {
    return withVehicle(super.getPickingInfo(params), this.props.vehicleAt);
  }
}

class VehicleMeshLayer extends SimpleMeshLayer<PickedVehicle, VehicleLayerProps> {
  static layerName = "VehicleMeshLayer";

  getPickingInfo(params: GetPickingInfoParams) {
    return withVehicle(super.getPickingInfo(params), this.props.vehicleAt);
  }
}

export function spriteLayer(
  data: BinaryData,
  atlas: VehicleAtlas,
  size: number,
  vehicleAt: VehicleAt,
  handlers: VehicleHandlers
): Layer {
  return new VehicleSpriteLayer({
    id: VEHICLES_LAYER_ID,
    data,
    iconAtlas: atlas.iconAtlas,
    iconMapping: atlas.iconMapping,
    getSize: size,
    sizeUnits: "pixels",
    billboard: false,
    pickable: true,
    vehicleAt,
    onClick: handlers.onClick,
    // Hover feedback is the ring below (via onHover and hoveredId), not
    // autoHighlight, which would stack a second treatment.
    onHover: handlers.onHover,
  });
}

export function meshLayer(
  type: string,
  data: BinaryData,
  sizeScale: number,
  vehicleAt: VehicleAt,
  handlers: VehicleHandlers
): Layer {
  return new VehicleMeshLayer({
    id: `${VEHICLES_LAYER_ID}-mesh-${type}`,
    data,
    mesh: VEHICLE_MESHES[type],
    sizeScale,
    // Matte: vehicles should read by silhouette and shading, not by a
    // specular highlight sliding across them as the camera turns.
    material: {
      ambient: 0.6,
      diffuse: 0.78,
      shininess: 24,
      specularColor: [38, 40, 48],
    },
    pickable: true,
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
}

/** Colours of the rings and badges. Reads computed style: resolve once, not per frame. */
export function resolveMarkColors() {
  return {
    selectedStroke: resolveMapColor(SELECTED_TOKEN),
    selectedFill: resolveMapColor(SELECTED_TOKEN, SELECTED_FILL_ALPHA),
    selectedHalo: resolveMapColor(SELECTED_TOKEN, SELECTED_HALO_ALPHA),
    hoverStroke: resolveMapColor(HOVER_TOKEN, HOVER_STROKE_ALPHA),
    hoverBg: resolveMapColor(HOVER_TOKEN, HOVER_BG_ALPHA),
    condition: resolveMapColor(CONDITION_TOKEN, CONDITION_RING_ALPHA),
    parkedBadge: resolveMapColor(CONDITION_TOKEN, PARKED_BADGE_ALPHA),
    badgeInk: resolveMapColor("var(--color-map-casing)"),
    label: resolveMapColor(LABEL_TOKEN),
  };
}

export type MarkColors = ReturnType<typeof resolveMarkColors>;

/** Halo and ring under the selected and hovered vehicles. */
export function highlightLayers(
  highlighted: MarkedVehicle[],
  ringSize: number,
  colors: MarkColors
): Layer[] {
  const ringKey = highlighted.map((d) => `${d.id}:${d.isSelected}`).join("|");
  return [
    // Wide soft disc behind the selected vehicle only: findable at any zoom
    // without a heavier ring competing with the sprite.
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-selection-halo",
      data: highlighted.filter((d) => d.isSelected),
      getPosition: (d) => d.position,
      getFillColor: colors.selectedHalo,
      getRadius: ringSize * 1.7,
      radiusUnits: "pixels",
      stroked: false,
      pickable: false,
      transitions: { getRadius: 200 },
    }),
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-highlight-ring",
      data: highlighted,
      getPosition: (d) => d.position,
      getFillColor: (d) => (d.isSelected ? colors.selectedFill : colors.hoverBg),
      getLineColor: (d) => (d.isSelected ? colors.selectedStroke : colors.hoverStroke),
      getRadius: (d) => ringSize * (d.isSelected ? 0.95 : 0.75),
      getLineWidth: (d) => (d.isSelected ? 3 : 2),
      radiusUnits: "pixels",
      lineWidthUnits: "pixels",
      stroked: true,
      pickable: false,
      updateTriggers: {
        getFillColor: ringKey,
        getLineColor: ringKey,
        getRadius: [ringKey, ringSize],
        getLineWidth: ringKey,
      },
      // Animate hover/select transitions instead of popping instantly between
      // colors/radius: deck.gl interpolates internally, no extra state needed.
      transitions: {
        getFillColor: 200,
        getLineColor: 200,
        getRadius: 200,
      },
    }),
  ];
}

/**
 * Condition ring and parked badge. Built from the marked subset only, so a run
 * without conditions adds no layers and no per-vehicle work.
 */
export function conditionLayers(
  marked: MarkedVehicle[],
  ringSize: number,
  colors: MarkColors
): Layer[] {
  if (marked.length === 0) return [];
  const parked = marked.filter((d) => d.mark === MARK_PARKED);
  const layers: Layer[] = [
    new ScatterplotLayer<MarkedVehicle>({
      id: "vehicle-condition-ring",
      data: marked,
      getPosition: (d) => d.position,
      // Outside the selection ring (0.95), so both read at once.
      getRadius: ringSize * 1.2,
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
        getPixelOffset: [ringSize * 0.95, -ringSize * 0.95],
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        pickable: false,
        updateTriggers: { getPixelOffset: ringSize },
      })
    );
  }
  return layers;
}
