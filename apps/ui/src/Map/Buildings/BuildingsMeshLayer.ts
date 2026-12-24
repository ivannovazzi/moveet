/**
 * Buildings as solid volumes under the map's light, with the shadow they throw.
 *
 * The geometry is deck.gl's extruded polygon. Its shading is replaced: walls get
 * darker towards the ground and carry a rim along the roof, which is what tells
 * one roof from the next where they are the same height, and close up a hint of
 * floors and windows, some of them lit at night.
 */
import { project32 } from "@deck.gl/core";
import { SolidPolygonLayer } from "@deck.gl/layers";
import type { Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { mapLightModule, type MapLight } from "@/components/Map/light";
import type { Building } from "./buildingsData";

/** Buildings rise out of the ground over this stretch of zoom. */
const RISE_ZOOM = [14, 15] as const;
/** Shadows from here on: further out they are a pixel wide. */
const SHADOW_MIN_ZOOM = 14.75;
/**
 * Height a building approaches but never passes, as a share of the camera's: one
 * taller than that would stand in front of everything else.
 */
const MAX_SHARE_OF_CAMERA = 0.45;
/** Metres of a camera's height per pixel of ground: deck.gl's camera is 1.5 screens away. */
const CAMERA_SCREENS = 1.5;

type BuildingUniforms = { rise: number; maxHeight: number; shadow: number };

const UNIFORMS = `\
layout(std140) uniform buildingUniforms {
  float rise;
  float maxHeight;
  float shadow;
} building;
`;

const buildingModule = {
  name: "building",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: { rise: "f32", maxHeight: "f32", shadow: "f32" },
} as const satisfies ShaderModule<BuildingUniforms, BuildingUniforms>;

const COMMON_VS = `\
in vec4 fillColors;
out vec3 vColor;
out vec3 vNormal;
// Metres along the wall, above the ground, and the height of the building.
out vec3 vFacade;
flat out float vSeed;

float drawnHeight(float height) {
  // Close to true while low, and never above the limit.
  return building.rise * building.maxHeight * (1.0 - exp(-height / building.maxHeight));
}

void place(vec3 at, vec3 at64Low, float height, float share, vec3 normal, float along) {
  float drawn = drawnHeight(height);
  vec3 offset = vec3(0.0, 0.0, drawn * share);
  if (building.shadow > 0.5) {
    offset = vec3(-mapLight.sunDirection.xy / max(mapLight.sunDirection.z, 0.35) * drawn * share, 0.0);
  }
  gl_Position = project_position_to_clipspace(at, at64Low, project_size(offset), geometry.position);
  vColor = fillColors.rgb;
  vNormal = normal;
  vFacade = vec3(along, height * share, height);
  vSeed = fract(height * 37.719);
}
`;

const vsTop = `#version 300 es
#define SHADER_NAME buildings-roof-vs
in vec3 vertexPositions;
in vec3 vertexPositions64Low;
in float elevations;
${COMMON_VS}
void main(void) {
  place(vertexPositions, vertexPositions64Low, elevations, 1.0, vec3(0.0, 0.0, 1.0), 0.0);
}
`;

const vsSide = `#version 300 es
#define SHADER_NAME buildings-wall-vs
in vec2 positions;
in vec3 vertexPositions;
in vec3 nextVertexPositions;
in vec3 vertexPositions64Low;
in vec3 nextVertexPositions64Low;
in float elevations;
in float instanceVertexValid;
${COMMON_VS}
void main(void) {
  if (instanceVertexValid < 0.5) {
    gl_Position = vec4(0.0);
    return;
  }
  vec3 edge = nextVertexPositions - vertexPositions
    + (nextVertexPositions64Low - vertexPositions64Low);
  // Degrees to metres.
  vec2 wall = edge.xy * project.commonUnitsPerWorldUnit.xy / project.commonUnitsPerMeter.xy;
  place(
    mix(vertexPositions, nextVertexPositions, positions.x),
    mix(vertexPositions64Low, nextVertexPositions64Low, positions.x),
    elevations,
    positions.y,
    vec3(normalize(vec2(-wall.y, wall.x)), 0.0),
    positions.x * length(wall));
}
`;

const fs = `#version 300 es
#define SHADER_NAME buildings-fs
precision highp float;
in vec3 vColor;
in vec3 vNormal;
in vec3 vFacade;
flat in float vSeed;
out vec4 fragColor;

/** 1 inside [from, to] of a cell, with soft edges one pixel wide. */
float band(float at, float from, float to, float pixel) {
  return clamp((at - from) / pixel + 0.5, 0.0, 1.0) * clamp((to - at) / pixel + 0.5, 0.0, 1.0);
}

float random(vec2 cell) {
  return fract(sin(dot(cell, vec2(12.9898, 78.233)) + vSeed * 91.7) * 43758.5453);
}

void main(void) {
  if (building.shadow > 0.5) {
    // One depth for all shadows, so that where two overlap only one is drawn.
    gl_FragDepth = 0.999999;
    fragColor = vec4(0.0, 0.0, 0.0, mix(0.34, 0.16, mapLight.night));
    return;
  }
  gl_FragDepth = gl_FragCoord.z;

  vec3 normal = normalize(vNormal);
  vec3 color = vColor * (0.92 + 0.16 * vSeed);
  vec3 lit = mapLight_shade(color, normal);
  if (normal.z < 0.5) {
    float up = vFacade.y;
    float below = vFacade.z - up;
    float pixel = max(fwidth(up), 1e-3);
    // Less light reaches the foot of a wall.
    lit *= mix(0.68, 1.0, smoothstep(0.0, 9.0, up));

    float acrossPixel = max(fwidth(vFacade.x), 1e-3);
    float near = 1.0 - smoothstep(0.35, 0.8, max(pixel, acrossPixel));
    if (near > 0.0) {
      vec2 cell = vec2(floor(vFacade.x / 2.8), floor(up / 3.2));
      float window = band(mod(vFacade.x, 2.8), 0.75, 2.05, acrossPixel)
        * band(mod(up, 3.2), 1.0, 2.35, pixel) * step(1.2, below);
      vec3 glass = lit * 0.66;
      float inUse = step(0.8, random(cell)) * mapLight.night;
      glass = mix(glass, vec3(0.62, 0.53, 0.36), inUse * 0.75);
      lit = mix(lit, glass, window * near * 0.85);
    }
    // The edge of the roof.
    float rim = 1.0 - clamp((below - 0.45) / max(pixel, 0.05) + 0.5, 0.0, 1.0);
    lit = mix(lit, mapLight_shade(color, vec3(0.0, 0.0, 1.0)) * 1.16, rim * 0.9);
  }
  fragColor = vec4(lit, layer.opacity);
}
`;

export interface BuildingsMeshLayerProps {
  light: MapLight;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export class BuildingsMeshLayer extends SolidPolygonLayer<Building, BuildingsMeshLayerProps> {
  static layerName = "BuildingsMeshLayer";

  // biome-ignore lint/suspicious/noExplicitAny: matches the base class.
  getShaders(type: any) {
    const base = super.getShaders(type);
    // Of the base layer's modules only the uniforms that deck.gl and it set.
    const own = base.modules.filter(({ name }: ShaderModule) =>
      ["layer", "picking", "solidPolygon"].includes(name)
    );
    return {
      ...base,
      vs: type === "top" ? vsTop : vsSide,
      fs,
      modules: [project32, mapLightModule, buildingModule, ...own],
    };
  }

  // biome-ignore lint/suspicious/noExplicitAny: matches the base class.
  draw(options: any): void {
    const { sideModel, topModel } = this.state as { sideModel?: Model; topModel?: Model };
    const models = [sideModel, topModel].filter((model) => model !== undefined);
    const { zoom, height, metersPerPixel } = this.context.viewport as unknown as {
      zoom: number;
      height: number;
      metersPerPixel: number;
    };
    const { light } = this.props;
    const [from, to] = RISE_ZOOM;
    const set = (shadow: number) => {
      for (const { shaderInputs } of models) {
        shaderInputs.setProps({
          mapLight: light,
          building: {
            rise: 0.15 + 0.85 * clamp01((zoom - from) / (to - from)),
            maxHeight: CAMERA_SCREENS * height * metersPerPixel * MAX_SHARE_OF_CAMERA,
            shadow,
          },
        });
      }
    };
    if (zoom >= SHADOW_MIN_ZOOM) {
      set(1);
      super.draw(options);
    }
    set(0);
    super.draw(options);
  }
}
