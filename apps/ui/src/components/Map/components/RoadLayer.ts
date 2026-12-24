/**
 * The road network: a dark casing, a kerb close up, then the roads over both.
 *
 * Every road's casing is drawn before any road's surface, so two that meet run
 * into each other instead of showing the outline of the one drawn later. That
 * takes one model and up to three draws of it, not three layers that would each
 * hold and tessellate the network.
 *
 * Lane markings are worked out in the shader from the distance along and across
 * the road, and stop short of junctions.
 */
import type { DefaultProps } from "@deck.gl/core";
import { PathLayer, type PathLayerProps } from "@deck.gl/layers";
import type { Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { MIN_PX_GROWTH, MIN_PX_ZOOM } from "./roadStyle";
import { MEASURES, type DrawnRoad } from "./roadPaths";

type Vec3 = [number, number, number];

/** Colours of what goes with a road, 0 to 1. */
export interface RoadPalette {
  ground: Vec3;
  casing: Vec3;
  kerb: Vec3;
  marking: Vec3;
}

interface RoadLayerExtraProps {
  palette: RoadPalette;
  /** The road stands off the ground: a stronger edge, and none across its ends. */
  bridge: boolean;
  /** Zoom from which minor roads are drawn in full; further out they are faint. */
  minorFrom: number;
  /** Width in metres, least width in pixels, lanes (negative: one way), 1 for a minor road. */
  getRoad: (road: DrawnRoad) => [number, number, number, number];
  /** Per point of a road, see `roadMeasures`. */
  getMeasures: (road: DrawnRoad) => ArrayLike<number>;
}

const PASS = { casing: 0, kerb: 1, surface: 2 } as const;

/** Casings from here on; further out they would eat the thin roads. */
const CASING_MIN_ZOOM = 12.75;
export const KERB_MIN_ZOOM = 16.5;
/** Markings fade in over this stretch. The measures have to be there by its start. */
export const MARKINGS_ZOOM = [16.6, 17.6] as const;

type RoadUniforms = {
  ground: Vec3;
  casing: Vec3;
  kerb: Vec3;
  marking: Vec3;
  pass: number;
  /** Width added on each side in this pass: at least so many pixels, or metres. */
  borderPixels: number;
  borderMeters: number;
  minPxScale: number;
  markings: number;
  minorShare: number;
};

const UNIFORMS = `\
layout(std140) uniform roadUniforms {
  vec3 ground;
  vec3 casing;
  vec3 kerb;
  vec3 marking;
  float pass;
  float borderPixels;
  float borderMeters;
  float minPxScale;
  float markings;
  float minorShare;
} road;
`;

const roadModule = {
  name: "road",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: {
    ground: "vec3<f32>",
    casing: "vec3<f32>",
    kerb: "vec3<f32>",
    marking: "vec3<f32>",
    pass: "f32",
    borderPixels: "f32",
    borderMeters: "f32",
    minPxScale: "f32",
    markings: "f32",
    minorShare: "f32",
  },
} as const satisfies ShaderModule<RoadUniforms, RoadUniforms>;

const inject = {
  "vs:#decl": `\
// Width in metres, least width in pixels, painted lanes (negative: one way), minor road.
in vec4 instanceRoads;
in vec4 instanceMeasures;
out float vRoadHalf;
flat out vec4 vRoad;
flat out vec4 vMeasures;
`,
  "vs:DECKGL_FILTER_SIZE": `\
  float trueWidth = project_size_to_pixel(instanceRoads.x);
  float roadWidth = max(trueWidth, instanceRoads.y * road.minPxScale);
  float border = max(road.borderPixels, project_size_to_pixel(road.borderMeters));
  // A thin road gets a thin edge.
  if (road.pass < 1.5) border = min(border, roadWidth * 0.45);
  vRoadHalf = 0.5 * instanceRoads.x * roadWidth / max(trueWidth, 1e-6);
  vRoad = instanceRoads;
  vMeasures = instanceMeasures;
  size.xy = vec2(project_pixel_size(roadWidth * 0.5 + border));
`,
  "fs:#decl": `\
in float vRoadHalf;
flat in vec4 vRoad;
flat in vec4 vMeasures;

/** How much of a pixel lies within \`halfWidth\` of a line \`away\` from it. */
float road_line(float away, float halfWidth, float pixel) {
  return clamp((halfWidth - away) / pixel + 0.5, 0.0, 1.0) * min(1.0, 2.0 * halfWidth / pixel);
}

float road_dash(float along, float painted, float period, float pixel) {
  return road_line(abs(mod(along, period) - painted * 0.5), painted * 0.5, pixel);
}

float road_markings(vec2 uv) {
  float across = uv.x * vRoadHalf;
  float way = uv.y * vRoadHalf;
  float along = vMeasures.x + way;
  float open = smoothstep(7.0, 8.0, min(vMeasures.y + way, vMeasures.z - way));
  float pixel = max(fwidth(across), 1e-3);
  float alongPixel = max(fwidth(along), 1e-3);
  float lanes = abs(vRoad.z);
  bool oneWay = vRoad.z < 0.0;
  float verge = vRoad.x > 8.0 ? 1.0 : 0.6;
  float lane = (2.0 * vRoadHalf - verge) / lanes;
  float fromEdge = across + 0.5 * lane * lanes;

  float paint = 0.0;
  if (lanes > 1.5) {
    float line = clamp(floor(fromEdge / lane + 0.5), 1.0, lanes - 1.0);
    float away = abs(fromEdge - line * lane);
    bool middle = !oneWay && abs(line - lanes * 0.5) < 0.25;
    paint = middle && lanes > 2.5
      ? road_line(abs(away - 0.16), 0.06, pixel)
      : road_line(away, 0.07, pixel) * road_dash(along, 3.0, 9.0, alongPixel);
  }
  if (lanes > 2.5 || oneWay && lanes > 1.5) {
    paint = max(paint, 0.6 * road_line(abs(abs(across) - 0.5 * lane * lanes), 0.06, pixel));
  }
  if (oneWay) {
    // An arrow in every lane, now and then.
    float y = mod(along, 48.0) - 20.0;
    float x = abs(fract(fromEdge / lane) - 0.5) * lane;
    float shaft = road_line(x, 0.08, pixel) * step(0.0, y) * step(y, 2.6);
    float head = road_line(x, max(4.4 - y, 0.0) * 0.26, pixel) * step(2.6, y) * step(y, 4.4);
    paint = max(paint, 0.8 * max(shaft, head) * step(0.0, fromEdge) * step(fromEdge, lane * lanes));
  }
  return paint * open;
}
`,
  // What `roadMeasures` takes off the round ends, in half widths of the road.
  "fs:#main-start": `\
  if (vPathPosition.y < floor(vMeasures.w) / 255.0 - 1.0) discard;
  if (vPathPosition.y > vPathLength + 1.0 - fract(vMeasures.w) / 0.99) discard;
`,
  "fs:DECKGL_FILTER_COLOR": `\
  if (road.pass < 0.5) {
    color.rgb = road.casing;
  } else if (road.pass < 1.5) {
    color.rgb = road.kerb;
  } else {
    color.rgb = mix(road.ground, color.rgb, mix(1.0, road.minorShare, vRoad.w));
    if (road.markings > 0.0 && abs(vRoad.z) > 0.5) {
      color.rgb = mix(color.rgb, road.marking, road_markings(geometry.uv) * road.markings);
    }
  }
`,
};

const defaultProps: DefaultProps<PathLayerProps<DrawnRoad> & RoadLayerExtraProps> = {
  palette: { type: "object", value: null as unknown as RoadPalette, compare: true },
  bridge: false,
  minorFrom: 13,
  getRoad: {
    type: "accessor",
    value: ({ width, minPx, lanes, oneWay, tier }) => [
      width,
      minPx,
      oneWay ? -lanes : lanes,
      tier === "minor" ? 1 : 0,
    ],
  },
  getMeasures: { type: "accessor", value: () => [0, 0, 0, 0] },
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export class RoadLayer extends PathLayer<DrawnRoad, RoadLayerExtraProps> {
  static layerName = "RoadLayer";
  // biome-ignore lint/suspicious/noExplicitAny: the base class types its defaults without the extra props.
  static defaultProps = defaultProps as any;

  getShaders() {
    const base = super.getShaders();
    return { ...base, inject, modules: [...base.modules, roadModule] };
  }

  initializeState(): void {
    super.initializeState();
    this.getAttributeManager()?.addInstanced({
      instanceRoads: { size: 4, accessor: "getRoad" },
      instanceMeasures: {
        size: MEASURES,
        accessor: "getMeasures",
        defaultValue: [0, 0, 0, 0],
      },
    });
  }

  draw(): void {
    const { model } = this.state as { model?: Model };
    if (!model) return;
    const { zoom } = this.context.viewport;
    const { palette, bridge, minorFrom } = this.props;
    const minPxScale = MIN_PX_GROWTH ** (zoom - MIN_PX_ZOOM);
    const [from, to] = MARKINGS_ZOOM;
    const shared = {
      ...palette,
      minPxScale,
      markings: clamp01((zoom - from) / (to - from)),
      minorShare: 0.4 + 0.6 * clamp01((zoom - minorFrom + 2) / 2.75),
    };
    const kerb = zoom >= KERB_MIN_ZOOM;
    const pass = (uniforms: Pick<RoadUniforms, "pass" | "borderPixels" | "borderMeters">) => {
      // A bridge's edge runs along its sides only: across its ends it would cut the road.
      const caps = bridge && uniforms.pass !== PASS.surface ? 0 : 1;
      model.shaderInputs.setProps({
        path: {
          jointType: 1,
          capType: caps,
          billboard: false,
          widthUnits: 1,
          widthScale: 1,
          miterLimit: 4,
          widthMinPixels: 0,
          widthMaxPixels: Number.MAX_SAFE_INTEGER,
        },
        road: { ...shared, ...uniforms },
      });
      model.draw(this.context.renderPass);
    };
    if (zoom >= CASING_MIN_ZOOM) {
      const casing = Math.min(1.75, (zoom - CASING_MIN_ZOOM) * 0.6 + 0.4);
      pass({
        pass: PASS.casing,
        borderPixels: casing + (bridge ? 0.75 : 0) + (kerb ? 1 : 0),
        borderMeters: bridge ? 0.8 : 0.5,
      });
    }
    if (kerb) pass({ pass: PASS.kerb, borderPixels: 1, borderMeters: bridge ? 0.35 : 0.2 });
    pass({ pass: PASS.surface, borderPixels: 0, borderMeters: 0 });
  }
}
