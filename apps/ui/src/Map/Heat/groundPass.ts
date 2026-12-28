/**
 * Drawing into textures that lie on the ground (`GroundFrame`), a pass at a time.
 */
import type { Device, Framebuffer, RenderPipelineParameters, Texture } from "@luma.gl/core";
import type { Model } from "@luma.gl/engine";

/** What is drawn is added to what is there. */
export const ADD: RenderPipelineParameters = {
  depthWriteEnabled: false,
  blend: true,
  blendColorOperation: "add",
  blendAlphaOperation: "add",
  blendColorSrcFactor: "one",
  blendColorDstFactor: "one",
  blendAlphaSrcFactor: "one",
  blendAlphaDstFactor: "one",
};

/** What is there is multiplied by the alpha that is drawn. */
export const SCALE: RenderPipelineParameters = {
  ...ADD,
  blendColorSrcFactor: "zero",
  blendColorDstFactor: "src-alpha",
  blendAlphaSrcFactor: "zero",
  blendAlphaDstFactor: "src-alpha",
};

export const REPLACE: RenderPipelineParameters = { depthWriteEnabled: false, blend: false };

/** One triangle over the whole target; `uv` runs from 0 to 1 across it. */
export const FULL_TARGET_VS = `\
#version 300 es
#define SHADER_NAME full-target-vertex
out vec2 uv;
void main() {
  uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** A texture and the framebuffer to draw into it. */
export interface Target {
  texture: Texture;
  framebuffer: Framebuffer;
}

export function createTarget(
  device: Device,
  id: string,
  format: "r16float" | "rgba8unorm",
  width: number,
  height: number
): Target {
  const texture = device.createTexture({
    id,
    format,
    width,
    height,
    sampler: {
      minFilter: "linear",
      magFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    },
  });
  return {
    texture,
    framebuffer: device.createFramebuffer({ id, width, height, colorAttachments: [texture] }),
  };
}

export function destroyTarget({ texture, framebuffer }: Target): void {
  framebuffer.destroy();
  texture.destroy();
}

/** Draws `model` into `target`, or only clears it without one. */
export function drawInto(
  device: Device,
  { framebuffer }: Target,
  model: Model | null,
  clear: boolean
): void {
  const pass = device.beginRenderPass({
    framebuffer,
    clearColor: clear ? [0, 0, 0, 0] : false,
    clearDepth: false,
    clearStencil: false,
  });
  model?.draw(pass);
  pass.end();
  device.submit();
}
