/**
 * Puts the heat on the map: one quad on the ground, coloured in the shader.
 *
 * It owns the textures, so taking the layer off the map frees all of it. Whoever
 * runs the `HeatField` calls `take` after each step and `follow` every frame; the
 * layer asks for a redraw when there is something new to see.
 */
import { Layer, project32, type DefaultProps, type LayerProps } from "@deck.gl/core";
import type { Texture } from "@luma.gl/core";
import { Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { metersPerPixelAt } from "../Vehicle/vehicleAppearance";
import { RAMP_TEXELS, type RampColor } from "./colorRamp";
import type { GroundWindow } from "./groundFrame";
import { blurAt, type HeatField } from "./heatField";
import { HeatTextures } from "./heatTextures";

interface HeatLayerProps {
  field: HeatField;
  /** `RAMP_TEXELS` colours from none to most. */
  ramp: readonly RampColor[];
}

/** How far the blurred part reaches past the screen, in screens. */
const MARGIN = 0.3;
/** It is made anew when the screen covers less than this share of it. */
const MIN_COVER = 0.35;
/** Or when the blur would be off by this factor. */
const BLUR_SLACK = 1.03;
/** Time in which the scale does most of the way to where it should be, ms. */
const SCALE_MS = 900;
/** Closer than this it is there. */
const SETTLED = 0.002;

const UNIFORMS = `\
layout(std140) uniform heatUniforms {
  vec4 corners;
  vec4 cornersLow;
  float gain;
} heat;
`;
type HeatUniforms = {
  /** West, south, east and north, and what single precision loses of them. */
  corners: [number, number, number, number];
  cornersLow: [number, number, number, number];
  /** From the texture to the scale. */
  gain: number;
};
type HeatBindings = {
  blurred: Texture;
  ramp: Texture;
};
const heatModule = {
  name: "heat",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: { corners: "vec4<f32>", cornersLow: "vec4<f32>", gain: "f32" },
} as const satisfies ShaderModule<HeatUniforms & HeatBindings, HeatUniforms, HeatBindings>;

const vs = `\
#version 300 es
#define SHADER_NAME heat-vertex
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 at = mix(heat.corners.xy, heat.corners.zw, uv);
  vec2 low = mix(heat.cornersLow.xy, heat.cornersLow.zw, uv);
  gl_Position = project_position_to_clipspace(vec3(at, 0.0), vec3(low, 0.0), vec3(0.0));
}
`;

const fs = `\
#version 300 es
#define SHADER_NAME heat-fragment
precision highp float;
uniform sampler2D blurred;
uniform sampler2D ramp;
in vec2 uv;
out vec4 fragColor;
void main() {
  // Steep where there is little and flat at the top, so that a street shows and
  // the one spot hotter than the rest does not burn out.
  float amount = 1.0 - exp(-HEAT_CURVE * texture(blurred, uv).r * heat.gain);
  fragColor = texture(ramp, vec2((amount * 255.0 + 0.5) / 256.0, 0.5));
  // A little noise, or the dark end shows its 256 steps as rings.
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  fragColor.a = clamp(fragColor.a * layer.opacity + (noise - 0.5) / 255.0, 0.0, 1.0);
}
`.replace("HEAT_CURVE", "1.6");

const defaultProps: DefaultProps<HeatLayerProps> = {
  field: { type: "object", value: null as unknown as HeatField, compare: false },
  ramp: { type: "array", value: [], compare: false },
};

type HeatState = {
  textures: HeatTextures;
  model: Model;
  ramp: Texture;
  corners: Pick<HeatUniforms, "corners" | "cornersLow">;
};

export class HeatLayer extends Layer<HeatLayerProps & LayerProps> {
  static layerName = "HeatLayer";
  static defaultProps = defaultProps;

  /** Nothing before the layer is on the map. */
  declare state: HeatState;

  private readonly window: GroundWindow = { west: 0, south: 0, east: 0, north: 0 };
  private seen: unknown;
  private sigma = 0;
  /** Top of the scale, now and where it is going. */
  private top = 0;
  private goal = 0;
  private drawnAt = 0;

  getShaders() {
    return super.getShaders({ vs, fs, modules: [project32, heatModule] });
  }

  initializeState(): void {
    const { device } = this.context;
    const { field, ramp } = this.props;
    const colors = new Uint8Array(ramp.length * 4);
    ramp.forEach((color, i) => {
      colors.set(color, i * 4);
    });
    // The textures start out empty, so the field has to as well.
    field.clear();
    this.setState({
      textures: new HeatTextures(device, field.frame),
      model: new Model(device, {
        ...this.getShaders(),
        id: this.props.id,
        topology: "triangle-strip",
        vertexCount: 4,
      }),
      ramp: device.createTexture({
        format: "rgba8unorm",
        width: RAMP_TEXELS,
        height: 1,
        data: colors,
        sampler: { minFilter: "linear", magFilter: "linear" },
      }),
      corners: { corners: [0, 0, 0, 0], cornersLow: [0, 0, 0, 0] },
    } satisfies HeatState);
  }

  finalizeState(context: Layer["context"]): void {
    super.finalizeState(context);
    this.state?.textures.destroy();
    this.state?.model.destroy();
    this.state?.ramp.destroy();
  }

  /** Whether it is on the map, so that heat has somewhere to go. */
  get isReady(): boolean {
    return this.state?.textures !== undefined;
  }

  /** Show what the field took in with its last step. */
  take(): void {
    if (!this.state) return;
    this.state.textures.add(this.props.field);
    this.goal = this.measure();
    this.blur();
    // The first heat has no scale to come from.
    if (this.top === 0) this.top = this.goal;
  }

  /** Take all heat off the map. */
  clear(): void {
    this.props.field.clear();
    this.state?.textures.clear();
    this.top = 0;
    this.setNeedsRedraw();
  }

  /** Keep up with the camera. Does nothing while that stands still. */
  follow(): void {
    const { viewport } = this.context;
    if (!this.state || viewport === this.seen) return;
    this.seen = viewport;
    const { zoom, latitude } = viewport as unknown as { zoom: number; latitude: number };
    const sigma = blurAt(zoom, metersPerPixelAt(zoom, latitude));
    const [west, south, east, north] = viewport.getBounds();
    const { frame } = this.props.field;
    // No further than the map, which matters with the horizon in view.
    const inside = (share: number) => Math.min(1, Math.max(0, share));
    const w = inside(frame.u(west));
    const e = inside(frame.u(east));
    const s = inside(frame.v(south));
    const n = inside(frame.v(north));
    if (e <= w || n <= s) return;
    const held = this.window;
    const off = sigma / this.sigma;
    const covered = w >= held.west && e <= held.east && s >= held.south && n <= held.north;
    const roomy =
      (e - w) * (n - s) < MIN_COVER ** 2 * (held.east - held.west) * (held.north - held.south);
    if (covered && !roomy && off < BLUR_SLACK && off > 1 / BLUR_SLACK) return;
    held.west = inside(w - (e - w) * MARGIN);
    held.east = inside(e + (e - w) * MARGIN);
    held.south = inside(s - (n - s) * MARGIN);
    held.north = inside(n + (n - s) * MARGIN);
    const rescaled = this.sigma > 0 && sigma !== this.sigma;
    this.sigma = sigma;
    if (rescaled && this.goal > 0) {
      // Another blur of the same heat: the scale goes with it at once.
      const goal = this.measure();
      this.top *= goal / this.goal;
      this.goal = goal;
    }
    this.blur();
  }

  draw(): void {
    const { state } = this;
    if (!state || this.top === 0) return;
    const now = performance.now();
    this.top += (this.goal - this.top) * (1 - Math.exp((this.drawnAt - now) / SCALE_MS));
    this.drawnAt = now;
    if (Math.abs(this.goal / this.top - 1) > SETTLED) this.setNeedsRedraw();
    const { model, textures, ramp, corners } = state;
    const { field } = this.props;
    model.shaderInputs.setProps({
      heat: {
        ...corners,
        gain:
          (textures.perSquareMeter * this.sigma * Math.sqrt(2 * Math.PI)) / (this.top * field.unit),
        blurred: textures.texture,
        ramp,
      },
    });
    model.draw(this.context.renderPass);
  }

  private blur(): void {
    if (!this.state || this.sigma === 0) return;
    const { field } = this.props;
    const { frame } = field;
    this.state.textures.blur(this.window, this.sigma, field, this.goal * field.unit);
    const { west, south, east, north } = this.window;
    const exact = [frame.lng(west), frame.lat(south), frame.lng(east), frame.lat(north)];
    this.state.corners = {
      corners: exact.map(Math.fround) as HeatUniforms["corners"],
      cornersLow: exact.map((x) => x - Math.fround(x)) as HeatUniforms["cornersLow"],
    };
    this.setNeedsRedraw();
  }

  private measure(): number {
    const { field } = this.props;
    return field.top(this.sigma) / field.unit;
  }
}
