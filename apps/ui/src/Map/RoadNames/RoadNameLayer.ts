/**
 * Street names drawn letter by letter along their roads.
 *
 * Each letter knows its name's spot, its own place in the name, and the course
 * of the road there. The shader does the rest: how large the text is at this
 * zoom, where on the road that puts the letter, which way up it reads. So the
 * camera can move in any way without anything being computed or uploaded here.
 *
 * `RoadNamesLayer` is mounted as the `characters` of a TextLayer, which makes
 * the font atlas.
 */
import {
  CompositeLayer,
  Layer,
  project32,
  type DefaultProps,
  type LayerProps,
  type UpdateParameters,
} from "@deck.gl/core";
import type { Texture } from "@luma.gl/core";
import { Geometry, Model } from "@luma.gl/engine";
import type { ShaderModule } from "@luma.gl/shadertools";
import { inkMiddle, letterMiddles, NAME_FONT_SIZE } from "./letters";
import { CURVE_POINTS, nameSizePx, type PlacedName } from "./placement";

type RGBA = [number, number, number, number];

/** A letter in the font atlas, as deck.gl lays it out. */
interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** From the top of the frame to the baseline. */
  anchorY: number;
}

export interface RoadNamesLayerProps {
  names: PlacedName[];
  /** Names that give way to another label. They fade out, and back in. */
  hidden: ReadonlySet<string>;
  textColor: RGBA;
  haloColor: RGBA;
}

interface AtlasProps {
  iconAtlas?: Texture | null;
  iconMapping: Record<string, Frame>;
}

/** One letter to draw. */
export interface Letter {
  name: PlacedName;
  row: number;
  /** From the middle of the name to the middle of the letter, em. */
  middle: number;
  /** Half the length of the name, em. */
  half: number;
  /** Top left corner of its frame, from the middle of the letter on the road, em. */
  corner: [number, number];
  frame: Frame;
}

/** The baseline lies this far under the middle of the road, em: letters sit centred on it. */
const BASELINE = 0.31;
/** Halo around the letters, em. */
const HALO = 0.085;
/** Encoding of the distance to a letter's edge in the atlas, see `nameFontSettings`. */
const SDF_EDGE = 0.75;
const SDF_RADIUS = 16;
export const nameFontSettings = {
  sdf: true,
  fontSize: NAME_FONT_SIZE,
  radius: SDF_RADIUS,
  buffer: 9,
};

/** Zoom levels before its own over which a name fades in. */
export const FADE_ZOOM = 0.3;
const FADE_SECONDS = 0.2;

type NameUniforms = {
  textColor: RGBA;
  haloColor: RGBA;
  atlasSize: [number, number];
  emPixels: number;
  zoom: number;
  bearing: number;
  cosPitch: number;
  now: number;
  pass: number;
};
type NameBindings = { atlas: Texture; curves: Texture };

const UNIFORMS = `\
layout(std140) uniform roadNameUniforms {
  vec4 textColor;
  vec4 haloColor;
  vec2 atlasSize;
  float emPixels;
  float zoom;
  float bearing;
  float cosPitch;
  float now;
  float pass;
} names;
`;

const roadNameModule = {
  name: "roadName",
  vs: UNIFORMS,
  fs: UNIFORMS,
  uniformTypes: {
    textColor: "vec4<f32>",
    haloColor: "vec4<f32>",
    atlasSize: "vec2<f32>",
    emPixels: "f32",
    zoom: "f32",
    bearing: "f32",
    cosPitch: "f32",
    now: "f32",
    pass: "f32",
  },
} as const satisfies ShaderModule<NameUniforms & NameBindings, NameUniforms, NameBindings>;

const vs = `\
#version 300 es
#define SHADER_NAME road-name-vertex
in vec2 positions;
in vec3 instancePositions;
in vec3 instancePositions64Low;
// Middle of the letter in the name, em; the corner of its box from there; row of its curve.
in vec4 instanceLetters;
in vec4 instanceFrames;
// Zoom from which it shows, size, half the length in em, reach of the curve.
in vec4 instanceNames;
// Share shown before and after a change, and when that was.
in vec3 instanceShown;

uniform sampler2D curves;

out vec2 vTexture;
out float vAlpha;

const float LAST = ${CURVE_POINTS - 1}.0;

float way_to(float index, float reach) {
  float u = 2.0 * index / LAST - 1.0;
  return sign(u) * u * u * reach;
}

// The same as \`curveAt\`. Past the ends it runs straight on.
vec2 curve_at(float way, float reach) {
  float u = sign(way) * sqrt(min(1.0, abs(way) / reach));
  float index = min(LAST - 1.0, floor((u + 1.0) * 0.5 * LAST));
  int row = int(instanceLetters.w);
  vec2 from = texelFetch(curves, ivec2(int(index), row), 0).xy;
  vec2 to = texelFetch(curves, ivec2(int(index) + 1, row), 0).xy;
  float start = way_to(index, reach);
  return mix(from, to, (way - start) / (way_to(index + 1.0, reach) - start));
}

vec4 to_clip(vec2 position) {
  return project_common_position_to_clipspace(vec4(position, 0.0, 1.0));
}

vec2 to_pixels(vec4 clip) {
  return clip.xy / clip.w * 0.5 * project.viewportSize / project.devicePixelRatio;
}

void main(void) {
  float em = names.emPixels * instanceNames.y / project.scale;
  float reach = instanceNames.w;
  float halfLength = min(instanceNames.z * em, reach);

  vec2 run = curve_at(halfLength, reach) - curve_at(-halfLength, reach);
  float angle = atan(run.y, run.x) + names.bearing;
  // Never upside down. Straight up counts as readable and straight down does
  // not, with some room, so that neighbours on one road agree.
  float onScreen = atan(sin(angle) * names.cosPitch, cos(angle));
  float turned = mod(onScreen + radians(84.0), 2.0 * PI);
  float way = turned < PI ? 1.0 : -1.0;

  // A tilted map squeezes a road that leads away. Its name takes more of the road
  // instead, as far as there is any.
  float squeezed = length(vec2(cos(angle), sin(angle) * names.cosPitch));
  float along = min(1.0 / squeezed, max(1.0, reach / halfLength));

  float middle = way * instanceLetters.x * em * along;
  float step = 0.5 * em * along;
  vec2 before = curve_at(middle - step, reach);
  vec2 after = curve_at(middle + step, reach);
  // Between the road and the chord: rounds off the corners of the line.
  vec2 centre = mix(curve_at(middle, reach), 0.5 * (before + after), 0.5);

  // Letters stand square to the line of the road as it runs on screen, so they are
  // the same all over a tilted map, and as wide as the road leaves room for.
  vec2 anchor = project_position(instancePositions, instancePositions64Low).xy;
  vec4 clip = to_clip(anchor + centre);
  vec2 right = way * (to_pixels(to_clip(anchor + after)) - to_pixels(to_clip(anchor + before)));
  vec2 up = normalize(vec2(-right.y, right.x));
  float scale = project.focalDistance / clip.w;
  // A little lower where the road itself is.
  float height = mix(length(vec2(sin(angle), cos(angle) * names.cosPitch)), 1.0, 0.7);
  vec2 box = instanceLetters.yz + positions * instanceFrames.zw / ${NAME_FONT_SIZE}.0 * vec2(1.0, -1.0);
  vec2 offset = right * box.x + up * box.y * names.emPixels * instanceNames.y * scale * height;
  clip.xy += offset / (0.5 * project.viewportSize / project.devicePixelRatio) * clip.w;
  gl_Position = clip;
  vTexture = (instanceFrames.xy + positions * instanceFrames.zw) / names.atlasSize;

  // Too far off on a tilted map, or too little road at this slant: better no name.
  float distant = smoothstep(0.66, 0.82, project.focalDistance / to_clip(anchor).w);
  distant *= smoothstep(0.8, 0.9, squeezed * along);
  float shown = mix(
    instanceShown.x,
    instanceShown.y,
    clamp((names.now - instanceShown.z) / ${FADE_SECONDS}, 0.0, 1.0)
  );
  float zoomed = smoothstep(-${FADE_ZOOM}, 0.0, names.zoom - instanceNames.x);
  vAlpha = zoomed * shown * distant;
  if (vAlpha <= 0.0) gl_Position = vec4(0.0);
}
`;

const fs = `\
#version 300 es
#define SHADER_NAME road-name-fragment
precision highp float;
uniform sampler2D atlas;
in vec2 vTexture;
in float vAlpha;
out vec4 fragColor;

void main(void) {
  // Atlas pixels into the letter, and how many of them one pixel here covers.
  float inside = (texture(atlas, vTexture).a - ${SDF_EDGE}) * ${SDF_RADIUS}.0;
  vec2 dx = dFdx(vTexture * names.atlasSize);
  vec2 dy = dFdy(vTexture * names.atlasSize);
  float pixel = max(sqrt(0.5 * (dot(dx, dx) + dot(dy, dy))), 1e-3);
  vec4 color = names.pass < 0.5 ? names.haloColor : names.textColor;
  float edge = names.pass < 0.5 ? ${(HALO * NAME_FONT_SIZE).toFixed(3)} : 0.0;
  float cover = clamp((inside + edge) / pixel + 0.5, 0.0, 1.0);
  // The halo comes last and goes first: alone it is only a smudge.
  float alpha = names.pass < 0.5 ? vAlpha * vAlpha * vAlpha : vAlpha;
  fragColor = vec4(color.rgb, color.a * cover * alpha);
  if (fragColor.a < 0.004) discard;
}
`;

/** What to draw for `names`, with the frames of their letters in the atlas. */
export function lettersOf(names: PlacedName[], mapping: Record<string, Frame>): Letter[] {
  return names.flatMap((name, row) => {
    const { letters, middles, width } = letterMiddles(name.text);
    return letters.flatMap((letter, i) => {
      const frame = mapping[letter];
      if (!frame || letter === " ") return [];
      const corner: [number, number] = [
        inkMiddle(letter) - frame.width / 2 / NAME_FONT_SIZE,
        frame.anchorY / NAME_FONT_SIZE - BASELINE,
      ];
      return [{ name, row, middle: middles[i], half: width / 2, corner, frame }];
    });
  });
}

const seconds = () => performance.now() / 1000;

/** How much of a name shows before and after its last change, and when that was. */
type Shown = [before: number, after: number, since: number];

export class RoadNamesLayer extends CompositeLayer<RoadNamesLayerProps & AtlasProps> {
  static layerName = "RoadNamesLayer";

  declare state: { letters: Letter[]; shown: Map<string, Shown> };

  initializeState(): void {
    this.state = { letters: [], shown: new Map() };
  }

  updateState({ props, oldProps }: UpdateParameters<this>): void {
    const renamed = props.names !== oldProps.names || props.iconMapping !== oldProps.iconMapping;
    if (renamed) this.setState({ letters: lettersOf(props.names, props.iconMapping) });
    if (renamed || props.hidden !== oldProps.hidden) {
      const now = seconds();
      const shown = new Map<string, Shown>();
      for (const { id } of props.names) {
        const last = this.state.shown.get(id);
        const after = props.hidden.has(id) ? 0 : 1;
        shown.set(id, last?.[1] === after ? last : [last?.[1] ?? 0, after, now]);
      }
      this.setState({ shown });
    }
  }

  renderLayers() {
    const { names, textColor, haloColor, iconAtlas } = this.props;
    const { letters, shown } = this.state;
    return new RoadLettersLayer(
      { names, textColor, haloColor, iconAtlas },
      this.getSubLayerProps({ id: "letters", updateTriggers: { getShown: shown } }),
      {
        data: letters,
        getShown: ({ name }: Letter) => shown.get(name.id) ?? [0, 1, 0],
      }
    );
  }
}

interface RoadLettersProps {
  names: PlacedName[];
  textColor: RGBA;
  haloColor: RGBA;
  iconAtlas?: Texture | null;
  getShown: (letter: Letter) => Shown;
}

const defaultProps: DefaultProps<LayerProps & RoadLettersProps> = {
  names: { type: "array", value: [], compare: false },
  textColor: { type: "color", value: [255, 255, 255, 255] },
  haloColor: { type: "color", value: [0, 0, 0, 255] },
  iconAtlas: { type: "image", value: null, async: true },
  getPosition: { type: "accessor", value: ({ name }: Letter) => name.position },
  getLetter: {
    type: "accessor",
    value: ({ middle, corner, row }: Letter) => [middle, corner[0], corner[1], row],
  },
  getFrame: {
    type: "accessor",
    value: ({ frame }: Letter) => [frame.x, frame.y, frame.width, frame.height],
  },
  getName: {
    type: "accessor",
    value: ({ name, half }: Letter) => [name.minZoom, name.scale, half, name.reach],
  },
  getShown: { type: "accessor", value: [0, 1, 0] },
  // biome-ignore lint/suspicious/noExplicitAny: accessors that are not props of their own.
} as any;

class RoadLettersLayer extends Layer<RoadLettersProps> {
  static layerName = "RoadLettersLayer";
  static defaultProps = defaultProps;

  declare state: { model: Model; curves?: Texture; changedAt: number };

  getShaders() {
    return super.getShaders({ vs, fs, modules: [project32, roadNameModule] });
  }

  initializeState(): void {
    this.getAttributeManager()?.addInstanced({
      instancePositions: {
        size: 3,
        type: "float64",
        fp64: this.use64bitPositions(),
        accessor: "getPosition",
      },
      instanceLetters: { size: 4, accessor: "getLetter" },
      instanceFrames: { size: 4, accessor: "getFrame" },
      instanceNames: { size: 4, accessor: "getName" },
      instanceShown: { size: 3, accessor: "getShown" },
    });
    this.setState({
      changedAt: 0,
      model: new Model(this.context.device, {
        ...this.getShaders(),
        id: this.props.id,
        bufferLayout: this.getAttributeManager()?.getBufferLayouts(),
        geometry: new Geometry({
          topology: "triangle-strip",
          attributes: {
            positions: { size: 2, value: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]) },
          },
        }),
        isInstanced: true,
      }),
    });
  }

  updateState(params: UpdateParameters<this>): void {
    super.updateState(params);
    const { props, oldProps, changeFlags } = params;
    if (changeFlags.dataChanged || changeFlags.updateTriggersChanged) {
      this.setState({ changedAt: seconds() });
    }
    if (props.names === oldProps.names || props.names.length === 0) return;
    const data = new Float32Array(2 * CURVE_POINTS * props.names.length);
    props.names.forEach(({ curve }, row) => {
      data.set(curve, 2 * CURVE_POINTS * row);
    });
    this.state.curves?.destroy();
    this.setState({
      curves: this.context.device.createTexture({
        width: CURVE_POINTS,
        height: props.names.length,
        format: "rg32float",
        data,
        sampler: { minFilter: "nearest", magFilter: "nearest" },
      }),
    });
  }

  finalizeState(context: Layer["context"]): void {
    super.finalizeState(context);
    this.state.curves?.destroy();
  }

  draw(): void {
    const { model, curves, changedAt } = this.state;
    const { iconAtlas, textColor, haloColor } = this.props;
    if (!iconAtlas || !curves) return;
    const { zoom } = this.context.viewport;
    const { bearing = 0, pitch = 0 } = this.context.viewport as {
      bearing?: number;
      pitch?: number;
    };
    const now = seconds();
    const shared = {
      textColor: textColor.map((value) => value / 255) as RGBA,
      haloColor: haloColor.map((value) => value / 255) as RGBA,
      atlasSize: [iconAtlas.width, iconAtlas.height] as [number, number],
      emPixels: nameSizePx(zoom),
      zoom,
      bearing: (bearing * Math.PI) / 180,
      cosPitch: Math.cos((pitch * Math.PI) / 180),
      now,
    };
    // All halos first, so that none covers part of the letter before it.
    for (const pass of [0, 1]) {
      model.shaderInputs.setProps({ roadName: { ...shared, pass, atlas: iconAtlas, curves } });
      model.draw(this.context.renderPass);
    }
    if (now < changedAt + FADE_SECONDS) this.setNeedsRedraw();
  }
}
