/**
 * The heat on the GPU: one texture over the whole map that vehicles add to, and a
 * smaller one over what is on screen, blurred, that the map shows.
 *
 * Nothing here runs per frame. Heat is added about once a second (more often with
 * a fast clock), and blurred then and when the camera has gone somewhere else.
 */
import type { Buffer, Device, Texture } from "@luma.gl/core";
import { Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import type { GroundFrame, GroundWindow } from "./groundFrame";
import {
  ADD,
  createTarget,
  destroyTarget,
  drawInto,
  FULL_TARGET_VS,
  REPLACE,
  SCALE,
  type Target,
} from "./groundPass";
import { SEGMENT_SIZE, type HeatField } from "./heatField";

/** Ground under one texel of the whole map, m, as far as the largest texture allows. */
const TEXEL_M = 6;
const MAX_TEXELS = 2048;
/** Side of the blurred texture. It holds nothing sharp, so it can be small. */
export const BLUR_TEXELS = 512;
/** Without float textures heat is cut off at this many times the top of the scale. */
const COARSE_TOPS = 3;
/** Half the width of the line a vehicle leaves, texels. */
const STROKE = 1.6;

const DEPOSIT_UNIFORMS = `\
layout(std140) uniform depositUniforms {
  vec2 size;
  float weight;
} deposit;
`;
type DepositUniforms = {
  size: [number, number];
  weight: number;
};
const depositModule = {
  name: "deposit",
  vs: DEPOSIT_UNIFORMS,
  fs: DEPOSIT_UNIFORMS,
  uniformTypes: { size: "vec2<f32>", weight: "f32" },
} as const satisfies ShaderModule<DepositUniforms>;

const DEPOSIT_VS = `\
#version 300 es
#define SHADER_NAME heat-deposit-vertex
in vec4 segments;
in float weights;
out vec2 vPlace;
flat out float vLength;
flat out float vHeat;
const float STROKE = ${STROKE};
void main() {
  vec2 from = segments.xy * deposit.size;
  vec2 to = segments.zw * deposit.size;
  vec2 way = to - from;
  float len = length(way);
  vec2 along = len > 1e-4 ? way / len : vec2(1.0, 0.0);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  // Along the way from where it began, and across it.
  vPlace = vec2(mix(-STROKE, len + STROKE, corner.x), mix(-STROKE, STROKE, corner.y));
  vec2 at = from + along * vPlace.x + vec2(-along.y, along.x) * vPlace.y;
  vLength = len;
  // However long the way, the same heat in total.
  vHeat = deposit.weight * weights / (len * STROKE * 16.0 / 15.0 + STROKE * STROKE * 3.14159265 / 3.0);
  gl_Position = vec4(at / deposit.size * 2.0 - 1.0, 0.0, 1.0);
}
`;
const DEPOSIT_FS = `\
#version 300 es
#define SHADER_NAME heat-deposit-fragment
precision highp float;
in vec2 vPlace;
flat in float vLength;
flat in float vHeat;
out vec4 heat;
const float STROKE = ${STROKE};
void main() {
  float off = length(vec2(vPlace.x - clamp(vPlace.x, 0.0, vLength), vPlace.y)) / STROKE;
  float share = max(0.0, 1.0 - off * off);
  heat = vec4(vHeat * share * share, 0.0, 0.0, 1.0);
}
`;

const FADE_UNIFORMS = `\
layout(std140) uniform fadeUniforms {
  float factor;
} fade;
`;
type FadeUniforms = {
  factor: number;
};
const fadeModule = {
  name: "fade",
  fs: FADE_UNIFORMS,
  uniformTypes: { factor: "f32" },
} as const satisfies ShaderModule<FadeUniforms>;
const FADE_FS = `\
#version 300 es
#define SHADER_NAME heat-fade-fragment
precision highp float;
out vec4 color;
void main() {
  color = vec4(0.0, 0.0, 0.0, fade.factor);
}
`;

const BLUR_UNIFORMS = `\
layout(std140) uniform blurUniforms {
  vec4 window;
  vec2 stride;
  float sigma;
  float taps;
} blur;
`;
type BlurUniforms = {
  /** Part of the source to read: its corner and its size. */
  window: [number, number, number, number];
  /** From one sample to the next, in the source. */
  stride: [number, number];
  /** In samples; 0 for a plain average. */
  sigma: number;
  /** Samples to either side, or along each edge of the box for the average. */
  taps: number;
};
type BlurBindings = {
  source: Texture;
};
const blurModule = {
  name: "blur",
  fs: BLUR_UNIFORMS,
  uniformTypes: {
    window: "vec4<f32>",
    stride: "vec2<f32>",
    sigma: "f32",
    taps: "f32",
  },
} as const satisfies ShaderModule<BlurUniforms & BlurBindings, BlurUniforms, BlurBindings>;
const BLUR_FS = `\
#version 300 es
#define SHADER_NAME heat-blur-fragment
precision highp float;
uniform sampler2D source;
in vec2 uv;
out vec4 heat;
void main() {
  vec2 at = blur.window.xy + uv * blur.window.zw;
  float sum = 0.0;
  float total = 0.0;
  int taps = int(blur.taps);
  if (blur.sigma == 0.0) {
    // Seen from far off a texel here covers several there: take them all in, or
    // streets flicker as the map moves.
    for (int y = 0; y < taps; y++) {
      for (int x = 0; x < taps; x++) {
        vec2 off = (vec2(x, y) + 0.5) / blur.taps - 0.5;
        sum += texture(source, at + off * blur.stride).r;
      }
    }
    total = blur.taps * blur.taps;
  } else {
    for (int i = -taps; i <= taps; i++) {
      float off = float(i);
      float weight = exp(-0.5 * off * off / (blur.sigma * blur.sigma));
      sum += weight * texture(source, at + off * blur.stride).r;
      total += weight;
    }
  }
  heat = vec4(sum / total, 0.0, 0.0, 1.0);
}
`;

/** The averaged ground is read from further out than the window by the blur. */
const WHOLE: [number, number, number, number] = [0, 0, 1, 1];

export class HeatTextures {
  /** Vehicles per square metre that a value of 1 in the blurred texture stands for. */
  perSquareMeter = 1;

  private readonly ground: Target | null;
  private readonly blurred: [Target, Target];
  private readonly deposits: Model | null;
  private readonly fades: Model | null;
  private readonly blurs: Model;
  private segments: Buffer | null = null;
  /** Without float targets: the coarse copy that the field keeps, uploaded. */
  private coarse: Texture | null = null;
  private coarseBytes = new Uint8ClampedArray(0);

  constructor(
    private readonly device: Device,
    private readonly frame: GroundFrame
  ) {
    const floats =
      device.features.has("float16-renderable-webgl") &&
      device.features.has("float16-filterable-webgl");
    const format = floats ? "r16float" : "rgba8unorm";
    const longest = Math.max(frame.width, frame.height);
    const texel = Math.max(TEXEL_M, longest / MAX_TEXELS);
    this.ground = floats
      ? createTarget(
          device,
          "heat-ground",
          format,
          Math.ceil(frame.width / texel),
          Math.ceil(frame.height / texel)
        )
      : null;
    this.blurred = [
      createTarget(device, "heat-blur-a", format, BLUR_TEXELS, BLUR_TEXELS),
      createTarget(device, "heat-blur-b", format, BLUR_TEXELS, BLUR_TEXELS),
    ];
    this.deposits = floats
      ? new Model(device, {
          id: "heat-deposit",
          vs: DEPOSIT_VS,
          fs: DEPOSIT_FS,
          modules: [depositModule],
          topology: "triangle-strip",
          vertexCount: 4,
          isInstanced: true,
          bufferLayout: [
            {
              name: "ways",
              stepMode: "instance",
              byteStride: SEGMENT_SIZE * 4,
              attributes: [
                { attribute: "segments", format: "float32x4", byteOffset: 0 },
                { attribute: "weights", format: "float32", byteOffset: 16 },
              ],
            },
          ],
          parameters: ADD,
        })
      : null;
    this.fades = floats
      ? new Model(device, {
          id: "heat-fade",
          vs: FULL_TARGET_VS,
          fs: FADE_FS,
          modules: [fadeModule],
          vertexCount: 3,
          parameters: SCALE,
        })
      : null;
    this.blurs = new Model(device, {
      id: "heat-blur",
      vs: FULL_TARGET_VS,
      fs: BLUR_FS,
      modules: [blurModule],
      vertexCount: 3,
      parameters: REPLACE,
    });
    this.clear();
  }

  /** The blurred heat of the last `blur`. */
  get texture(): Texture {
    return this.blurred[0].texture;
  }

  clear(): void {
    if (this.ground) drawInto(this.device, this.ground, null, true);
    for (const target of this.blurred) drawInto(this.device, target, null, true);
  }

  /** Take over what the field took in with its last step. */
  add(field: HeatField): void {
    const { device, ground, deposits, fades } = this;
    const fade = field.takeFade();
    if (!ground || !deposits || !fades) return;
    if (fade !== 1) {
      fades.shaderInputs.setProps({ fade: { factor: fade } });
      drawInto(device, ground, fades, false);
    }
    if (field.count === 0) return;
    if (!this.segments || this.segments.byteLength < field.segments.byteLength) {
      this.segments?.destroy();
      this.segments = device.createBuffer({ byteLength: field.segments.byteLength });
      deposits.setAttributes({ ways: this.segments });
    }
    this.segments.write(field.segments.subarray(0, field.count * SEGMENT_SIZE));
    deposits.setInstanceCount(field.count);
    const { width, height } = ground.texture;
    deposits.shaderInputs.setProps({
      deposit: { size: [width, height], weight: field.weight },
    });
    drawInto(device, ground, deposits, false);
    this.perSquareMeter = (width * height) / (this.frame.width * this.frame.height);
  }

  /**
   * Blur the heat inside `window` over `sigma` metres. `top` is what the field
   * says the scale goes up to for that.
   */
  blur(window: GroundWindow, sigma: number, field: HeatField, top: number): void {
    const [a, b] = this.blurred;
    const across = window.east - window.west;
    const up = window.north - window.south;
    if (!this.ground) {
      this.takeCoarse(field, COARSE_TOPS * field.topCell);
      this.perSquareMeter = (COARSE_TOPS * top) / (sigma * Math.sqrt(2 * Math.PI));
      if (this.coarse) {
        this.pass(a, this.coarse, {
          window: [window.west, window.south, across, up],
          stride: [0, 0],
          sigma: 0,
          taps: 1,
        });
      }
      return;
    }
    const source = this.ground.texture;
    const texelU = across / BLUR_TEXELS;
    const texelV = up / BLUR_TEXELS;
    // Two texels to a sample, which the bilinear lookup averages.
    const covers = Math.max(texelU * source.width, texelV * source.height);
    this.pass(b, source, {
      window: [window.west, window.south, across, up],
      stride: [texelU, texelV],
      sigma: 0,
      taps: Math.min(8, Math.max(1, Math.ceil(covers / 2))),
    });
    this.pass(a, b.texture, spread(sigma / (across * this.frame.width), true));
    this.pass(b, a.texture, spread(sigma / (up * this.frame.height), false));
    // The result always ends up in the same texture.
    this.blurred.reverse();
  }

  destroy(): void {
    for (const target of [this.ground, ...this.blurred]) if (target) destroyTarget(target);
    this.deposits?.destroy();
    this.fades?.destroy();
    this.blurs.destroy();
    this.segments?.destroy();
    this.coarse?.destroy();
  }

  private pass(target: Target, source: Texture, uniforms: BlurUniforms): void {
    this.blurs.shaderInputs.setProps({ blur: { ...uniforms, source } });
    drawInto(this.device, target, this.blurs, true);
  }

  /** The coarse copy, already blurred, in as many steps as eight bits have. */
  private takeCoarse({ blurred, columns, rows }: HeatField, most: number): void {
    if (this.coarseBytes.length !== blurred.length) {
      this.coarseBytes = new Uint8ClampedArray(blurred.length);
    }
    for (let i = 0; i < blurred.length; i++) this.coarseBytes[i] = (255 * blurred[i]) / most;
    this.coarse ??= this.device.createTexture({
      format: "r8unorm",
      width: columns,
      height: rows,
      sampler: { minFilter: "linear", magFilter: "linear" },
    });
    this.coarse.writeData(this.coarseBytes);
  }
}

/** Blur along one axis over `sigma`, a share of the texture's side. */
function spread(sigma: number, across: boolean): BlurUniforms {
  const texels = sigma * BLUR_TEXELS;
  // Wide blurs skip texels, which are smooth by then, and never more than 20 samples.
  const stride = Math.max(1, (texels * 2.7) / 20);
  const step = stride / BLUR_TEXELS;
  return {
    window: WHOLE,
    stride: across ? [step, 0] : [0, step],
    sigma: Math.max(0.01, texels / stride),
    taps: Math.min(20, Math.ceil((texels * 2.7) / stride)),
  };
}
