import { LayerExtension, type Accessor, type Layer } from "@deck.gl/core";

export interface RouteTrimProps<DataT = unknown> {
  /**
   * Metres from the start of the route: one for an icon, one per point for a path.
   */
  getRouteAt?: Accessor<DataT, number | number[]>;
  /** Where the vehicle is now, in the same metres; null while nobody knows. */
  routeStart?: () => number | null;
  /** What to draw: the route ahead of the vehicle, or the one it has driven. */
  routePart?: "ahead" | "behind";
}

/** Further than any route, m. What is there is ahead of every vehicle. */
export const ALWAYS_AHEAD_M = 1e9;

const PATH_VERTEX = `
vRouteAt = vPathLength > 0.0
  ? mix(instanceRouteAt, instanceRouteNext, vPathPosition.y / vPathLength)
  : instanceRouteAt;
float routeSpan = abs(instanceRouteNext - instanceRouteAt);
vRouteCap = vec2(vPathPosition.x, routeSpan > 0.0 ? vPathLength / routeSpan : 1e6);
`;

const ICON_VERTEX = `
vRouteAt = instanceRouteAt;
vRouteCap = vec2(0.0, 1e6);
`;

/**
 * Cuts a route off at the vehicle, for a `PathLayer` or an `IconLayer`.
 *
 * The vehicle moves in every frame and the route does not. So the whole route is
 * uploaded once, each point with how far along it is, and where to cut is a
 * uniform that is asked for as the layer is drawn: no React, no new layer and no
 * upload for it. A path ends in half a circle there, like its other end.
 */
export class RouteTrimExtension extends LayerExtension {
  static extensionName = "RouteTrimExtension";
  static defaultProps = {
    getRouteAt: { type: "accessor", value: 0 },
    routeStart: { type: "function", value: null, optional: true },
    routePart: "ahead",
  };

  getShaders(this: Layer) {
    return {
      modules: [
        {
          name: "routeTrim",
          inject: {
            "vs:#decl": `
in float instanceRouteAt;
in float instanceRouteNext;
out float vRouteAt;
out vec2 vRouteCap;
`,
            "vs:#main-end": "pathTesselator" in this.state ? PATH_VERTEX : ICON_VERTEX,
            "fs:#decl": `
layout(std140) uniform routeTrimUniforms {
  float at;
  float side;
} routeTrim;
in float vRouteAt;
in vec2 vRouteCap;
`,
            "fs:#main-start": `
float routePast = (routeTrim.at - vRouteAt) * routeTrim.side;
if (routePast > 0.0 && length(vec2(vRouteCap.x, routePast * vRouteCap.y)) > 1.0) discard;
`,
          },
          uniformTypes: { at: "f32" as const, side: "f32" as const },
        },
      ],
    };
  }

  initializeState(this: Layer): void {
    this.getAttributeManager()?.addInstanced({
      instanceRouteAt: {
        size: 1,
        accessor: "getRouteAt",
        shaderAttributes: {
          instanceRouteAt: { vertexOffset: 0 },
          instanceRouteNext: { vertexOffset: 1 },
        },
      },
    });
  }

  draw(this: Layer<RouteTrimProps>): void {
    const { routeStart, routePart } = this.props;
    this.setShaderModuleProps({
      routeTrim: {
        at: routeStart?.() ?? -ALWAYS_AHEAD_M,
        side: routePart === "behind" ? -1 : 1,
      },
    });
  }
}
