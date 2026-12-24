/**
 * Reads the fleet back out of the layers `VehiclesLayer` publishes.
 *
 * Vehicles reach deck.gl as typed arrays, one row per instance. Tests want to
 * know what is drawn for vehicle "v1", so this turns the rows back into
 * objects, going through the same instance index and atlas the GPU would.
 */
import type { BinaryData } from "@/Map/Vehicle/vehicleInstances";
import type { MarkedVehicle } from "@/Map/Vehicle/vehicleLayers";
import type { IconMappingEntry } from "@/Map/Vehicle/vehicleIconAtlas";

export interface DrawnVehicle {
  id: string;
  /** [lng, lat] */
  position: [number, number];
  /** Degrees counterclockwise, within a turn below zero. */
  angle: number;
  /** A sprite's cell in pixels, a mesh's multiple of its true size. */
  size: number;
  /** Atlas key; undefined for a mesh. */
  icon: string | undefined;
  color: number[];
  isSelected: boolean;
  isHovered: boolean;
}

interface LayerLike {
  id: string;
  props: Record<string, unknown>;
}

function row(data: BinaryData, name: string, index: number): number[] | undefined {
  const attribute = data.attributes[name];
  if (!attribute) return undefined;
  const { value, size } = attribute;
  return [...value.subarray(index * size, (index + 1) * size)];
}

/** Without a `layerId`: the sprites, or the dots where those stand in for them. */
export function drawnVehicles(layers: unknown[], layerId?: string): DrawnVehicle[] {
  const all = layers as LayerLike[];
  const layer = layerId
    ? all.find((l) => l.id === layerId)
    : (all.find((l) => l.id === "vehicles") ?? all.find((l) => l.id === "vehicles-dots"));
  if (!layer) return [];
  const data = layer.props.data as BinaryData;
  const vehicleAt = layer.props.vehicleAt as (index: number) => { id: string };
  const mapping = Object.entries(
    (layer.props.iconMapping ?? {}) as Record<string, IconMappingEntry>
  );
  const ring = all.find((l) => l.id === "vehicle-highlight-ring");
  const highlighted = (ring?.props.data ?? []) as MarkedVehicle[];

  return Array.from({ length: data.length }, (_, i) => {
    const { id } = vehicleAt(i);
    const [lng, lat] = row(data, "instancePositions", i) as number[];
    const matrix = row(data, "instanceModelMatrix", i);
    let angle = row(data, "instanceAngles", i)?.[0] ?? 0;
    if (matrix) {
      angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI;
      if (angle > 0) angle -= 360;
    }
    const icon = row(data, "instanceIconDefs", i);
    const mark = highlighted.find((d) => d.id === id);
    return {
      id,
      position: [lng, lat],
      angle,
      size: matrix ? Math.hypot(matrix[0], matrix[1]) : (row(data, "instanceSizes", i)?.[0] ?? 0),
      icon: icon && mapping.find(([, cell]) => cell.x === icon[2] && cell.y === icon[3])?.[0],
      color: row(data, "instanceColors", i) as number[],
      isSelected: mark?.isSelected ?? false,
      isHovered: mark?.isHovered ?? false,
    };
  });
}
