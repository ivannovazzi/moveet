/**
 * Vehicles in 3D: paint, glass and lamps under the map's light, standing on a
 * soft shadow. One instanced draw per vehicle type and pass.
 *
 * The passes are, in order: the ground under each vehicle (its shadow, and at
 * night the light of its headlamps), its outline where a building hides it, and
 * the vehicle itself.
 */
import type { GetPickingInfoParams, PickingInfo } from "@deck.gl/core";
import { project32, picking } from "@deck.gl/core";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { Geometry, Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { mapLightModule, type MapLight } from "../../components/Map/light";
import { MATERIAL, type VehicleMesh } from "./vehicleMeshes";

/** What a pick of a vehicle carries as its `object`. */
export interface PickedVehicle {
  id: string;
}

/** What deck.gl tells a layer about the pass it draws. */
export interface PassParams {
  shaderModuleProps?: { picking?: { isActive?: boolean } };
}

/** Looks up the vehicle drawn at an instance index. */
export type VehicleAt = (index: number) => PickedVehicle | undefined;

/** Binary data has no objects for deck.gl to find, so name the vehicle here. */
export function withVehicle(info: PickingInfo, vehicleAt: VehicleAt): PickingInfo<PickedVehicle> {
  info.object = info.index >= 0 ? vehicleAt(info.index) : undefined;
  return info;
}

const PASS = { ground: 0, hidden: 1, body: 2 } as const;

/** Reach of the ground pass beyond the footprint, metres: the shadow's, and the lamps' ahead. */
const SHADOW_MARGIN = 2.2;
const BEAM_LENGTH = 11;

type VehicleUniforms = {
  halfSize: [number, number];
  height: number;
  pass: number;
};

const UNIFORMS = `\
layout(std140) uniform vehicleUniforms {
  vec2 halfSize;
  float height;
  float pass;
} vehicle;
`;

const vehicleModule = {
  name: "vehicle",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: { halfSize: "vec2<f32>", height: "f32", pass: "f32" },
} as const satisfies ShaderModule<VehicleUniforms, VehicleUniforms>;

const INSTANCE_INPUTS = `\
in vec3 instancePositions;
in vec3 instancePositions64Low;
in vec4 instanceColors;
in vec3 instanceModelMatrixCol0;
in vec3 instanceModelMatrixCol1;
in vec3 instanceModelMatrixCol2;
`;

const vs = `#version 300 es
#define SHADER_NAME vehicle-mesh-layer-vs
in vec3 positions;
in vec3 normals;
in vec3 colors;
in vec2 texCoords;
${INSTANCE_INPUTS}
out vec3 vNormal;
out vec3 vView;
out vec4 vColor;
flat out float vMaterial;
flat out float vBraking;

void main(void) {
  geometry.worldPosition = instancePositions;
  geometry.pickingColor = picking_getPickingColorFromInstanceID();
  mat3 turn = mat3(instanceModelMatrixCol0, instanceModelMatrixCol1, instanceModelMatrixCol2);
  vec3 offset = project_size(turn * positions);
  gl_Position = project_position_to_clipspace(
    instancePositions, instancePositions64Low, offset, geometry.position);
  vView = project.cameraPosition - geometry.position.xyz;
  vNormal = normalize(turn * normals);
  geometry.normal = vNormal;
  vColor = vec4(colors * mix(vec3(1.0), instanceColors.rgb, texCoords.x), 1.0);
  vMaterial = texCoords.y;
  // An alpha just under full marks a standing vehicle (see meshColorFor).
  vBraking = instanceColors.a < 0.999 ? 1.0 : 0.0;
  DECKGL_FILTER_GL_POSITION(gl_Position, geometry);
  DECKGL_FILTER_COLOR(vColor, geometry);
}
`;

const fs = `#version 300 es
#define SHADER_NAME vehicle-mesh-layer-fs
precision highp float;
in vec3 vNormal;
in vec3 vView;
in vec4 vColor;
flat in float vMaterial;
flat in float vBraking;
out vec4 fragColor;

bool isMaterial(int wanted) {
  return int(vMaterial + 0.5) == wanted;
}

void main(void) {
  if (vehicle.pass < 1.5) {
    // Behind a building: a plain shape, to say that something is there.
    fragColor = vec4(mix(vColor.rgb, vec3(0.8, 0.85, 0.95), 0.55), 0.3);
    DECKGL_FILTER_COLOR(fragColor, geometry);
    return;
  }
  vec3 normal = normalize(vNormal);
  vec3 view = normalize(vView);
  vec3 glint = normalize(mapLight.sunDirection + view);
  float grazing = pow(1.0 - max(dot(normal, view), 0.0), 3.0);
  float shine = max(dot(normal, glint), 0.0);

  vec3 color = mapLight_shade(vColor.rgb, normal);
  if (isMaterial(${MATERIAL.glass})) {
    // Glass is dark and carries the sky.
    vec3 sky = mapLight.skyColor * vec3(0.62, 0.74, 0.9);
    color = mix(color, sky, 0.22 + 0.55 * grazing);
    color += mapLight.sunColor * pow(shine, 90.0) * 0.9;
  } else if (isMaterial(${MATERIAL.headlamp})) {
    color = mix(color, vec3(1.0, 0.97, 0.88), 0.25 + 0.75 * mapLight.night);
  } else if (isMaterial(${MATERIAL.taillamp})) {
    color = mix(color, vec3(0.86, 0.1, 0.09), 0.7 * mapLight.night);
    color = mix(color, vec3(1.0, 0.2, 0.15), 0.9 * vBraking);
  } else if (isMaterial(${MATERIAL.beacon})) {
    color = mix(color, vColor.rgb, 0.6 + 0.4 * mapLight.night);
  } else {
    color += mapLight.sunColor * (pow(shine, 36.0) * 0.22) + mapLight.skyColor * grazing * 0.1;
  }
  fragColor = vec4(color, layer.opacity);
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

const groundVs = `#version 300 es
#define SHADER_NAME vehicle-ground-vs
in vec2 positions;
${INSTANCE_INPUTS}
out vec2 vSpot;
out vec2 vSlant;

void main(void) {
  vec2 margin = vec2(${SHADOW_MARGIN.toFixed(2)});
  float ahead = mapLight.night > 0.05 ? ${BEAM_LENGTH.toFixed(2)} : margin.y;
  vSpot = vec2(
    positions.x * (vehicle.halfSize.x + margin.x),
    positions.y > 0.0 ? vehicle.halfSize.y + ahead : -vehicle.halfSize.y - margin.y);
  mat3 turn = mat3(instanceModelMatrixCol0, instanceModelMatrixCol1, instanceModelMatrixCol2);
  // Which way the shadow falls, as seen from the vehicle, for its height.
  vec2 away = -mapLight.sunDirection.xy / max(mapLight.sunDirection.z, 0.3);
  vec2 across = normalize(turn[0].xy);
  vec2 along = normalize(turn[1].xy);
  vSlant = vec2(dot(away, across), dot(away, along)) * min(vehicle.height, 2.4);
  gl_Position = project_position_to_clipspace(
    instancePositions, instancePositions64Low, project_size(turn * vec3(vSpot, 0.0)));
}
`;

const groundFs = `#version 300 es
#define SHADER_NAME vehicle-ground-fs
precision highp float;
in vec2 vSpot;
in vec2 vSlant;
out vec4 fragColor;

/** Metres outside a rounded rectangle, negative inside. */
float outside(vec2 at, vec2 halfSize) {
  vec2 corner = abs(at) - halfSize + 0.35;
  return length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - 0.35;
}

void main(void) {
  // Where the body meets the road, and the shadow it throws to one side.
  float contact = 1.0 - smoothstep(-0.5, 0.45, outside(vSpot, vehicle.halfSize));
  float thrown = 1.0 - smoothstep(-0.45, 0.6, outside(vSpot - vSlant * 0.55, vehicle.halfSize * 0.97));
  float shadow = max(contact * 0.62, thrown * mix(0.42, 0.16, mapLight.night));

  float distance = vSpot.y - vehicle.halfSize.y;
  float reach = ${BEAM_LENGTH.toFixed(2)};
  float spread = vehicle.halfSize.x * 0.8 + max(distance, 0.0) * 0.16;
  float beam = smoothstep(-0.2, 1.2, distance) * pow(max(1.0 - distance / reach, 0.0), 1.6)
    * (1.0 - smoothstep(spread * 0.45, spread, abs(vSpot.x)));
  float light = beam * 0.34 * mapLight.night * (1.0 - contact);

  float alpha = shadow + light;
  if (alpha < 0.004) discard;
  fragColor = vec4(vec3(1.0, 0.93, 0.76) * light / alpha, min(alpha, 1.0) * layer.opacity);
}
`;

export interface VehicleMeshLayerProps {
  vehicleAt: VehicleAt;
  light: MapLight;
  /** Show the vehicles that buildings hide, as a faint shape. */
  seeThrough: boolean;
}

/** GL state for the passes that must leave the depth buffer alone. */
const NO_DEPTH_WRITE = { depthMask: false };
const ONLY_HIDDEN = { depthMask: false, depthFunc: 0x0204 /* GREATER */ };

interface GLDevice {
  withParametersWebGL(parameters: object, draw: () => void): void;
}

export class VehicleMeshLayer extends SimpleMeshLayer<PickedVehicle, VehicleMeshLayerProps> {
  static layerName = "VehicleMeshLayer";

  getPickingInfo(params: GetPickingInfoParams) {
    return withVehicle(super.getPickingInfo(params), this.props.vehicleAt);
  }

  getShaders() {
    const base = super.getShaders();
    // Of the base layer's modules only the uniforms deck.gl sets on every model.
    const own = base.modules.filter(({ name }: ShaderModule) => name === "layer");
    return {
      ...base,
      vs,
      fs,
      modules: [project32, picking, mapLightModule, vehicleModule, ...own],
    };
  }

  // biome-ignore lint/suspicious/noExplicitAny: the base class does not export its mesh type.
  protected getModel(mesh: any): Model {
    const { attributes, indices, width, length, height } = mesh as VehicleMesh;
    const { device } = this.context;
    const shared = {
      ...this.getShaders(),
      bufferLayout: this.getAttributeManager()?.getBufferLayouts(),
      isInstanced: true,
    };
    const body = new Model(device, {
      ...shared,
      id: this.props.id,
      geometry: new Geometry({
        topology: "triangle-list",
        indices,
        attributes: {
          positions: attributes.POSITION,
          normals: attributes.NORMAL,
          colors: attributes.COLOR_0,
          texCoords: attributes.TEXCOORD_0,
        },
      }),
    });
    const ground = new Model(device, {
      ...shared,
      vs: groundVs,
      fs: groundFs,
      id: `${this.props.id}-ground`,
      geometry: new Geometry({
        topology: "triangle-strip",
        attributes: {
          positions: { size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]) },
        },
      }),
    });
    const halfSize: [number, number] = [width / 2, length / 2];
    body.shaderInputs.setProps({ vehicle: { halfSize, height, pass: PASS.body } });
    ground.shaderInputs.setProps({ vehicle: { halfSize, height, pass: PASS.ground } });
    // The base layer destroys the body it replaces, and on the way out all of `getModels`.
    (this.state as { ground?: Model }).ground?.destroy();
    this.setState({ ground });
    return body;
  }

  getModels(): Model[] {
    const { model, ground } = this.state as { model?: Model; ground?: Model };
    return [model, ground].filter((each) => each !== undefined);
  }

  draw({ shaderModuleProps }: PassParams & object) {
    const { model, ground } = this.state as { model?: Model; ground?: Model };
    if (!model || !ground) return;
    const { renderPass } = this.context;
    const device = this.context.device as unknown as GLDevice;
    const { light, seeThrough } = this.props;
    model.shaderInputs.setProps({ mapLight: light });
    if (!shaderModuleProps?.picking?.isActive) {
      ground.shaderInputs.setProps({ mapLight: light });
      // The base layer counts the instances for its own model only.
      ground.setInstanceCount(this.getNumInstances());
      device.withParametersWebGL(NO_DEPTH_WRITE, () => ground.draw(renderPass));
      if (seeThrough) {
        model.shaderInputs.setProps({ vehicle: { pass: PASS.hidden } });
        device.withParametersWebGL(ONLY_HIDDEN, () => model.draw(renderPass));
      }
    }
    model.shaderInputs.setProps({ vehicle: { pass: PASS.body } });
    model.draw(renderPass);
  }
}
