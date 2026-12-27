/**
 * Traffic signals in 3D: one instanced draw of `createSignalMesh` for all of
 * them. Which lamp is lit is a number per instance, so a change of state uploads
 * that number and nothing else. Size, lean and fading follow the camera from draw
 * to draw as uniforms, in step with the vehicles and without a new layer.
 */
import type { Accessor, DefaultProps } from "@deck.gl/core";
import { picking, project32 } from "@deck.gl/core";
import { SimpleMeshLayer, type SimpleMeshLayerProps } from "@deck.gl/mesh-layers";
import { Geometry, Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { type MapLight, mapLightModule } from "@/components/Map/light";
import type { SignalHead } from "./signalHeads";
import {
  GLOW_BASE_COLOR,
  HALO_M,
  HOUSING_HALF_WIDTH_M,
  SIGNAL_HEIGHT_M,
  type SignalMesh,
  signalLean,
  signalOpacity,
  signalScale,
} from "./signalMesh";

/** What is drawn: the lights, those behind something, or the shine around the lamps. */
const PASS = { light: 0, hidden: 1, halo: 2 } as const;

type SignalUniforms = {
  scale: number;
  lean: number;
  side: number;
  opacity: number;
  pass: number;
};

const UNIFORMS = `\
layout(std140) uniform signalUniforms {
  float scale;
  float lean;
  float side;
  float opacity;
  float pass;
} signal;
`;

const signalModule = {
  name: "signal",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: { scale: "f32", lean: "f32", side: "f32", opacity: "f32", pass: "f32" },
} as const satisfies ShaderModule<SignalUniforms, SignalUniforms>;

const vs = `#version 300 es
#define SHADER_NAME signal-mesh-layer-vs
in vec3 positions;
in vec3 normals;
in vec3 colors;
in vec2 texCoords;
in vec3 instancePositions;
in vec3 instancePositions64Low;
in vec3 instanceModelMatrixCol0;
in vec3 instanceModelMatrixCol1;
in vec3 instanceModelMatrixCol2;
in float instanceLit;
out vec3 vNormal;
out vec3 vColor;
out float vStrength;
flat out float vPart;
flat out float vIsLit;

void main(void) {
  geometry.worldPosition = instancePositions;
  mat3 turn = mat3(instanceModelMatrixCol0, instanceModelMatrixCol1, instanceModelMatrixCol2);
  // Back about its foot, and back along the lane by as much as the top moved on.
  mat3 lean = mat3(
    1.0, 0.0, 0.0,
    0.0, cos(signal.lean), -sin(signal.lean),
    0.0, sin(signal.lean), cos(signal.lean));
  vec3 at = lean * positions * signal.scale;
  at.y -= sin(signal.lean) * ${(SIGNAL_HEIGHT_M * 0.8).toFixed(2)} * signal.scale;
  // Enlarged, it grows away from the lane and not over it.
  at.x += signal.side * (signal.scale - 1.0) * ${HOUSING_HALF_WIDTH_M.toFixed(2)};
  vPart = floor((texCoords.y - 0.5) / 4.0) + 1.0;
  vIsLit = texCoords.y < 0.5 ? 0.0 : step(abs(mod(texCoords.y, 4.0) - instanceLit), 0.5);
  bool isHalo = vPart > 2.5;
  if (isHalo != (signal.pass > 1.5) || (vPart > 1.5 && vIsLit < 0.5)) {
    gl_Position = vec4(0.0);
    return;
  }
  vec4 center;
  gl_Position = project_position_to_clipspace(
    instancePositions, instancePositions64Low, project_size(turn * at), center);
  if (isHalo) {
    vec3 ahead = normalize(project.cameraPosition - center.xyz);
    vec3 right = normalize(cross(abs(ahead.z) > 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0), ahead));
    vec2 disc = normals.xy * ${HALO_M.toFixed(2)};
    // In front of the housing, so that it is seen from the side and from behind too.
    vec3 offset = right * disc.x + cross(ahead, right) * disc.y + ahead * 1.5;
    center.xyz += offset * project_size(signal.scale);
    gl_Position = project_common_position_to_clipspace(center);
  }
  vNormal = turn * lean * normals;
  vColor = colors;
  vStrength = texCoords.x;
}
`;

const fs = `#version 300 es
#define SHADER_NAME signal-mesh-layer-fs
precision highp float;
in vec3 vNormal;
in vec3 vColor;
in float vStrength;
flat in float vPart;
flat in float vIsLit;
out vec4 fragColor;

vec3 satin(vec3 color, vec3 normal) {
  float sheen = pow(max(dot(normal, mapLight.sunDirection), 0.0), 12.0);
  // Never as dark as other things in the shade: it has to stand out from the road.
  return mix(mapLight_shade(color, normal), color, 0.5) + 0.14 * sheen * mapLight.sunColor;
}

void main(void) {
  vec3 normal = normalize(vNormal);
  vec3 color;
  if (vPart > 2.5) {
    fragColor = vec4(mix(vColor, vec3(1.0), 0.12 * vStrength), min(0.9, 1.5 * vStrength * vStrength) * signal.opacity);
    return;
  }
  if (vPart < 0.5) {
    color = satin(vColor, normal);
  } else if (vPart < 1.5) {
    // A lit lamp shines by itself, at any hour; the others are dark glass.
    vec3 shining = mix(vColor, vec3(1.0), 0.25 * vStrength);
    color = mix(satin(vColor * 0.34, normal), shining, vIsLit);
  } else {
    vec3 housing = satin(vec3(${GLOW_BASE_COLOR.join(", ")}), normal);
    color = mix(housing, vColor, vIsLit * vStrength);
  }
  float alpha = signal.pass > 0.5 ? mix(0.22, 0.85, vIsLit * vStrength) : 1.0;
  fragColor = vec4(color, alpha * signal.opacity);
}
`;

export interface SignalMeshLayerProps {
  light: MapLight;
  /** The side of the road they stand on: 1 for the right, -1 for the left. */
  side: number;
  /** The number of the lit lamp, see `lampOf`. */
  getLit?: Accessor<SignalHead, number>;
}

const defaultProps: DefaultProps<SimpleMeshLayerProps & SignalMeshLayerProps> = {
  side: 1,
  getLit: { type: "accessor", value: 0 },
};

/** GL state for what something in front hides: a faint signal, its lit lamp clear. */
const ONLY_HIDDEN = { depthMask: false, depthFunc: 0x0204 /* GREATER */ };

/** The halo lies over what is behind it. */
const NO_DEPTH_WRITE = { depthMask: false };

interface GLDevice {
  withParametersWebGL(parameters: object, draw: () => void): void;
}

export class SignalMeshLayer extends SimpleMeshLayer<SignalHead, SignalMeshLayerProps> {
  static layerName = "SignalMeshLayer";
  static defaultProps = defaultProps;

  initializeState() {
    super.initializeState();
    this.getAttributeManager()?.addInstanced({ instanceLit: { size: 1, accessor: "getLit" } });
  }

  getShaders() {
    const base = super.getShaders();
    // Of the base layer's modules only the uniforms deck.gl sets on every model.
    const own = base.modules.filter(({ name }: ShaderModule) => name === "layer");
    return { ...base, vs, fs, modules: [project32, picking, mapLightModule, signalModule, ...own] };
  }

  // biome-ignore lint/suspicious/noExplicitAny: the base class does not export its mesh type.
  protected getModel(mesh: any): Model {
    const { indices, ...attributes } = mesh as SignalMesh;
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      bufferLayout: this.getAttributeManager()?.getBufferLayouts(),
      isInstanced: true,
      geometry: new Geometry({
        topology: "triangle-list",
        indices,
        attributes,
      }),
    });
  }

  draw() {
    const { model } = this.state as { model?: Model };
    const { renderPass, viewport } = this.context;
    const { zoom, latitude, pitch } = viewport as unknown as {
      zoom: number;
      latitude: number;
      pitch: number;
    };
    const opacity = signalOpacity(zoom);
    if (!model || opacity === 0) return;
    const device = this.context.device as unknown as GLDevice;
    const { light, side } = this.props;
    const scale = signalScale(zoom, latitude);
    const lean = signalLean(pitch);
    model.shaderInputs.setProps({
      mapLight: light,
      signal: { scale, lean, side, opacity, pass: PASS.hidden },
    });
    device.withParametersWebGL(ONLY_HIDDEN, () => model.draw(renderPass));
    model.shaderInputs.setProps({ signal: { pass: PASS.light } });
    model.draw(renderPass);
    model.shaderInputs.setProps({ signal: { pass: PASS.halo } });
    device.withParametersWebGL(NO_DEPTH_WRITE, () => model.draw(renderPass));
  }
}
