import { LayerExtension, type Accessor, type Layer, type UpdateParameters } from "@deck.gl/core";

export interface LaneOffsetProps<DataT = unknown> {
  /** To the right of the path's direction, in line widths. */
  getLaneOffset?: Accessor<DataT, number>;
  /** Share of the offset that applies now, 0 to 1: a map can fold the lanes far out. */
  laneSpread?: number;
}

/**
 * Moves each path of a `PathLayer` to its side of the road.
 *
 * `PathStyleExtension` has an offset too, but it cuts the line out of a wider
 * one, round caps included: where two pieces of a road meet, bits of the caps
 * stay behind as a bar across the road. Here the whole line moves, bends and
 * caps with it, and by how much is a uniform, so that zooming uploads nothing.
 */
export class LaneOffsetExtension extends LayerExtension {
  static extensionName = "LaneOffsetExtension";
  static defaultProps = {
    getLaneOffset: { type: "accessor", value: 0 },
    laneSpread: { type: "number", value: 1, min: 0, max: 1 },
  };

  getShaders() {
    return {
      modules: [
        {
          name: "laneOffset",
          inject: {
            "vs:#decl": `
layout(std140) uniform laneOffsetUniforms {
  float spread;
} laneOffset;
in float instanceLaneOffsets;
`,
            "vs:#main-end": `
{
  vec2 before = currPosition.xy - prevPosition.xy;
  vec2 after = nextPosition.xy - currPosition.xy;
  before = length(before) > 0.0 ? normalize(before) : normalize(after);
  after = length(after) > 0.0 ? normalize(after) : before;
  vec2 along = before + after;
  along = length(along) > 0.01 ? normalize(along) : after;
  float reach = 1.0 / max(dot(along, after), 0.5);
  vec2 toRight = vec2(along.y, -along.x) * reach * instanceLaneOffsets * laneOffset.spread;
  gl_Position = project_common_position_to_clipspace(
    geometry.position + vec4(toRight * 2.0 * width.x, 0.0, 0.0)
  );
}
`,
          },
          uniformTypes: { spread: "f32" as const },
        },
      ],
    };
  }

  initializeState(this: Layer): void {
    this.getAttributeManager()?.addInstanced({
      instanceLaneOffsets: { size: 1, accessor: "getLaneOffset" },
    });
  }

  updateState(this: Layer, { props }: UpdateParameters<Layer<LaneOffsetProps>>): void {
    this.setShaderModuleProps({
      laneOffset: { spread: props.laneSpread ?? 1 },
    });
  }
}
