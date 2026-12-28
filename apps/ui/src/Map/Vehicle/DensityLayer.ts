/**
 * Draws a `HexCount` on the ground: one instance per hexagon with a vehicle in
 * it, with its shape and its change of colour worked out in the shader.
 *
 * Whoever counts hands each new count to `show`. Hexagons then change colour,
 * come and go over a moment, and a count with hexagons of another size fades
 * in over the one before. The layer asks for frames only while that goes on.
 */
import { Layer, project32, type DefaultProps, type LayerProps } from "@deck.gl/core";
import type { Buffer } from "@luma.gl/core";
import { Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import type { RGBAColor } from "./densityView";
import type { GroundPlane, HexCount } from "./hexCount";
import { BYTES_PER_HEX, HexInstances } from "./hexInstances";

interface DensityLayerProps {
  /** Where the hexagons are measured from. */
  plane: GroundPlane;
  /** One colour per step, from few vehicles to many. */
  colorRange: readonly RGBAColor[];
}

/** How long a hexagon takes to its new colour, ms. */
const CHANGE_MS = 450;
/** How long hexagons of one size take to give way to those of another, ms. */
const FADE_MS = 220;
/** The longest a single frame takes these forward: the first one after a pause. */
const MAX_STEP_MS = 34;

const UNIFORMS = `\
layout(std140) uniform densityUniforms {
  vec2 origin;
  vec2 originLow;
  float radius;
  float progress;
  float strength;
} density;
`;
type DensityUniforms = {
  /** The point the hexagons are measured from, and what single precision loses of it. */
  origin: [number, number];
  originLow: [number, number];
  radius: number;
  /** From the last colours, at 0, to the new ones, at 1. */
  progress: number;
  strength: number;
};
const densityModule = {
  name: "density",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: {
    origin: "vec2<f32>",
    originLow: "vec2<f32>",
    radius: "f32",
    progress: "f32",
    strength: "f32",
  },
} as const satisfies ShaderModule<DensityUniforms>;

const vs = `\
#version 300 es
#define SHADER_NAME density-vertex
in vec2 centers;
in vec4 fromColors;
in vec4 toColors;
out vec2 at;
flat out vec4 color;
void main() {
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  // Weighted by opacity, so that what comes or goes keeps its colour.
  vec4 from = vec4(fromColors.rgb * fromColors.a, fromColors.a);
  vec4 to = vec4(toColors.rgb * toColors.a, toColors.a);
  color = mix(from, to, density.progress);
  color.rgb /= max(color.a, 0.001);
  gl_Position = project_position_to_clipspace(
    vec3(density.origin, 0.0),
    vec3(density.originLow, 0.0),
    vec3(centers + at * density.radius, 0.0)
  );
}
`;

const fs = `\
#version 300 es
#define SHADER_NAME density-fragment
precision highp float;
in vec2 at;
flat in vec4 color;
out vec4 fragColor;
// Middle to edge, in radii, which leaves a gap to the next hexagon at 0.866.
const float REACH = 0.815;
const float ROUND = 0.16;
/** Distance to the edge of a hexagon with a corner up; negative inside. */
float hexagon(vec2 p, float reach) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.5773503);
  p = abs(p.yx);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * reach, k.z * reach), reach);
  return length(p) * sign(p.y);
}
void main() {
  float edge = hexagon(at, REACH - ROUND) - ROUND;
  float pixel = fwidth(edge);
  float inside = 1.0 - smoothstep(-pixel, pixel, edge);
  // A little fainter towards the middle, so that the edge holds the shape.
  float body = mix(0.72, 1.0, smoothstep(-0.55, -0.02, edge));
  fragColor = vec4(color.rgb, color.a * inside * body * density.strength * layer.opacity);
  if (fragColor.a < 0.002) discard;
}
`;

const defaultProps: DefaultProps<DensityLayerProps> = {
  plane: { type: "object", value: null as unknown as GroundPlane, compare: false },
  colorRange: { type: "array", value: [], compare: false },
};

/** The hexagons of one size. */
interface Plate {
  model: Model;
  buffer: Buffer | null;
  radius: number;
  progress: number;
  strength: number;
  /** Where `strength` is going, 0 or 1. */
  goal: number;
}

type DensityState = { plates: [Plate, Plate] };

export class DensityLayer extends Layer<DensityLayerProps & LayerProps> {
  static layerName = "DensityLayer";
  static defaultProps = defaultProps;

  /** Nothing before the layer is on the map. */
  declare state: DensityState;

  private readonly instances = new HexInstances();
  private hasCovered = false;
  private drawnAt = 0;

  getShaders() {
    return super.getShaders({ vs, fs, modules: [project32, densityModule] });
  }

  initializeState(): void {
    const plate = (name: string): Plate => ({
      model: new Model(this.context.device, {
        ...this.getShaders(),
        id: `${this.props.id}-${name}`,
        topology: "triangle-strip",
        vertexCount: 4,
        isInstanced: true,
        instanceCount: 0,
        bufferLayout: [
          {
            name: "hexagons",
            stepMode: "instance",
            byteStride: BYTES_PER_HEX,
            attributes: [
              { attribute: "centers", format: "float32x2", byteOffset: 0 },
              { attribute: "fromColors", format: "unorm8x4", byteOffset: 8 },
              { attribute: "toColors", format: "unorm8x4", byteOffset: 12 },
            ],
          },
        ],
      }),
      buffer: null,
      radius: 0,
      progress: 1,
      strength: 0,
      goal: 0,
    });
    this.setState({ plates: [plate("a"), plate("b")] } satisfies DensityState);
  }

  /** Those that deck.gl tells about the camera. */
  getModels(): Model[] {
    return this.state?.plates.map(({ model }) => model) ?? [];
  }

  finalizeState(context: Layer["context"]): void {
    super.finalizeState(context);
    for (const { model, buffer } of this.state?.plates ?? []) {
      model.destroy();
      buffer?.destroy();
    }
  }

  /** Whether it is on the map, so that there is somewhere to draw. */
  get isReady(): boolean {
    return this.state?.plates !== undefined;
  }

  /** Whether it has faded in, so that nothing else needs to show the vehicles. */
  get isCovering(): boolean {
    return this.hasCovered;
  }

  /** Go over to the count `now` from `before`, the one that is shown. */
  show(now: HexCount, before: HexCount): void {
    if (!this.state) return;
    const { plates } = this.state;
    const isSameSize = plates[0].goal === 1 && plates[0].radius === now.radius;
    if (!isSameSize) {
      plates.reverse();
      plates[1].goal = 0;
      plates[0].goal = 1;
      plates[0].strength = 0;
      plates[0].radius = now.radius;
    }
    const plate = plates[0];
    const { instances } = this;
    const isChanged = instances.fill(now, isSameSize ? before : now, this.props.colorRange);
    plate.progress = isChanged ? 0 : 1;
    if (!plate.buffer || plate.buffer.byteLength < instances.byteLength) {
      plate.buffer?.destroy();
      // Room to grow, so that a few hexagons more do not need another buffer.
      plate.buffer = this.context.device.createBuffer({ byteLength: instances.byteLength * 2 });
      plate.model.setAttributes({ hexagons: plate.buffer });
    }
    plate.buffer.write(instances.bytes);
    plate.model.setInstanceCount(instances.count);
    this.setNeedsRedraw();
  }

  /** Fade out. */
  hide(): void {
    this.hasCovered = false;
    for (const plate of this.state?.plates ?? []) plate.goal = 0;
    this.setNeedsRedraw();
  }

  draw(): void {
    if (!this.state) return;
    const now = performance.now();
    const passed = Math.min(MAX_STEP_MS, now - this.drawnAt);
    this.drawnAt = now;
    const { plane } = this.props;
    const origin: [number, number] = [Math.fround(plane.lng), Math.fround(plane.lat)];
    const originLow: [number, number] = [plane.lng - origin[0], plane.lat - origin[1]];
    const [shown, leaving] = this.state.plates;
    for (const plate of [leaving, shown]) {
      const step = passed / FADE_MS;
      plate.strength =
        plate.goal === 1 ? Math.min(1, plate.strength + step) : Math.max(0, plate.strength - step);
      plate.progress = Math.min(1, plate.progress + passed / CHANGE_MS);
      if (plate.strength !== plate.goal || (plate.goal === 1 && plate.progress < 1)) {
        this.setNeedsRedraw();
      }
      if (plate.strength === 0 || !plate.buffer) continue;
      const { progress, strength, radius } = plate;
      plate.model.shaderInputs.setProps({
        density: { origin, originLow, radius, progress: smooth(progress), strength },
      });
      plate.model.draw(this.context.renderPass);
    }
    if (shown.goal === 1 && shown.strength === 1) this.hasCovered = true;
  }
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}
