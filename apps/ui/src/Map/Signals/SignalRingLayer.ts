/**
 * A round marker per signal whose border is a timer: a ring in the colour the
 * main road has now, as long as that colour still lasts.
 *
 * Everything is drawn in the shader. The plan of a signal is uploaded once, and
 * the time is one uniform that is read as the layer is drawn: no React, no new
 * layer and no upload for a frame. While the simulation stands still nothing
 * asks for one.
 */
import type { DefaultProps } from "@deck.gl/core";
import { ScatterplotLayer, type ScatterplotLayerProps } from "@deck.gl/layers";
import type { ShaderModule } from "@luma.gl/shadertools";
import type { Model } from "@luma.gl/engine";
import {
  isSimulatedTimeKnown,
  onSimulatedTimeAnchor,
  realDelay,
  simulatedNow,
} from "@/lib/simulatedTime";
import { SIGNAL_PHASE_GLSL, type SignalTiming } from "./signalPhase";
import { SignalTime } from "./signalTime";

type Vec3 = [number, number, number];

/** Colours from 0 to 1. */
export type SignalRingPalette = {
  red: Vec3;
  amber: Vec3;
  green: Vec3;
  /** The ring when it tells no time. */
  neutral: Vec3;
  disc: Vec3;
  ink: Vec3;
};

type RingUniforms = SignalRingPalette & { time: number; steady: number };

export interface SignalRingLayerExtraProps<DataT = unknown> {
  getTiming: (item: DataT) => SignalTiming;
  /** See `commonCycle`. */
  wrapSeconds: number;
  palette: SignalRingPalette;
}

/** Radius of the marker, with its dark edge. */
export const RING_MARKER_RADIUS_PX = 12.5;
/** Faster than this a ring only flickers. It comes back a little below. */
const STEADY_ABOVE = 20;
const MOVING_BELOW = 16;
/** Time between two frames asked for: the ring moves by less than a pixel. */
const FRAME_MS = 33;

const ringModule = {
  name: "signalRing",
  vs: `\
layout(std140) uniform signalRingUniforms {
  vec3 red;
  vec3 amber;
  vec3 green;
  vec3 neutral;
  vec3 disc;
  vec3 ink;
  float time;
  float steady;
} signalRing;
`,
  get fs() {
    return this.vs;
  },
  uniformTypes: {
    red: "vec3<f32>",
    amber: "vec3<f32>",
    green: "vec3<f32>",
    neutral: "vec3<f32>",
    disc: "vec3<f32>",
    ink: "vec3<f32>",
    time: "f32",
    steady: "f32",
  },
} as const satisfies ShaderModule<RingUniforms, RingUniforms>;

const inject = {
  "vs:#decl": `\
in vec4 instanceTimings;
flat out float vLamp;
flat out float vLeft;
${SIGNAL_PHASE_GLSL}`,
  "vs:#main-end": `\
  float into = signalInto(signalRing.time, instanceTimings.x, instanceTimings.y);
  vLamp = signalLamp(into, instanceTimings.z, instanceTimings.w);
  vLeft = signalLeft(into, instanceTimings.y, instanceTimings.z, instanceTimings.w);
  if (signalRing.steady > 0.5) {
    vLamp = -1.0;
    vLeft = 1.0;
  }
`,
  "fs:#decl": `\
flat in float vLamp;
flat in float vLeft;

const float RING_RADIUS = 10.0;
const float RING_HALF = 1.45;

/** How much of a pixel is inside an edge \`away\` pixels off, negative within. */
float ring_cover(float away) {
  return clamp(0.5 - away, 0.0, 1.0);
}

/** An arc clockwise from twelve o'clock with round ends, which vanish with it. */
float ring_arc(vec2 at, float share) {
  float full = 6.2831853;
  float end = share * full;
  float angle = mod(atan(at.x, at.y), full);
  float away = angle <= end
    ? abs(length(at) - RING_RADIUS)
    : min(
        length(at - vec2(0.0, RING_RADIUS)),
        length(at - RING_RADIUS * vec2(sin(end), cos(end)))
      );
  return ring_cover(away - RING_HALF * min(1.0, share * 25.0)) * step(0.0005, share);
}
`,
  "fs:DECKGL_FILTER_COLOR": `\
  vec2 at = geometry.uv * ${RING_MARKER_RADIUS_PX.toFixed(1)};
  vec3 state = vLamp < -0.5 ? signalRing.neutral
    : vLamp < 0.5 ? signalRing.red
    : vLamp < 1.5 ? signalRing.amber
    : signalRing.green;
  color.rgb = signalRing.disc;
  float track = ring_cover(abs(length(at) - RING_RADIUS) - RING_HALF);
  color.rgb = mix(color.rgb, state, 0.25 * track);
  color.rgb = mix(color.rgb, state, ring_arc(at, vLeft));

  // The glyph: a case with its three lamps, red at the top.
  vec2 corner = abs(at) - vec2(1.6, 4.6);
  float box = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - 1.6;
  color.rgb = mix(color.rgb, signalRing.ink, 0.7 * ring_cover(abs(box) - 0.45));
  for (int i = 0; i < 3; i++) {
    float lamp = float(i);
    bool lit = abs(lamp - vLamp) < 0.5;
    float away = length(at - vec2(0.0, 3.4 - 3.4 * lamp));
    color.rgb = mix(
      color.rgb,
      lit ? state : signalRing.ink,
      (lit ? 1.0 : 0.35) * ring_cover(away - (lit ? 1.9 : 0.9))
    );
  }
`,
};

const defaultProps: DefaultProps<ScatterplotLayerProps & SignalRingLayerExtraProps> = {
  getTiming: { type: "accessor", value: () => [0, 1, 1, 0] },
  wrapSeconds: 1,
  palette: { type: "object", value: null as unknown as SignalRingPalette },
  getRadius: RING_MARKER_RADIUS_PX,
  radiusUnits: "pixels",
  billboard: true,
};

interface RingState {
  model?: Model;
  time: SignalTime;
  steady: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  unsubscribe: () => void;
}

export class SignalRingLayer<DataT = unknown> extends ScatterplotLayer<
  DataT,
  SignalRingLayerExtraProps<DataT>
> {
  static layerName = "SignalRingLayer";
  // biome-ignore lint/suspicious/noExplicitAny: the base class types its defaults without the extra props.
  static defaultProps = defaultProps as any;

  getShaders() {
    const base = super.getShaders();
    return { ...base, inject, modules: [...base.modules, ringModule] };
  }

  initializeState(): void {
    super.initializeState();
    this.getAttributeManager()?.addInstanced({
      instanceTimings: { size: 4, accessor: "getTiming" },
    });
    const state = this.state as unknown as RingState;
    state.time = new SignalTime();
    state.steady = false;
    state.unsubscribe = onSimulatedTimeAnchor(() => {
      state.time.tick(simulatedNow(), 1 / realDelay(1), Date.now());
      this.setNeedsRedraw();
    });
  }

  finalizeState(context: Parameters<ScatterplotLayer["finalizeState"]>[0]): void {
    const state = this.state as unknown as RingState;
    clearTimeout(state.timer);
    state.unsubscribe();
    super.finalizeState(context);
  }

  draw(options: Parameters<ScatterplotLayer["draw"]>[0]): void {
    const state = this.state as unknown as RingState;
    const { palette, wrapSeconds, data } = this.props;
    const target = simulatedNow();
    const rate = 1 / realDelay(1);
    const shown = state.time.tick(target, rate, Date.now());
    state.steady = rate > (state.steady ? MOVING_BELOW : STEADY_ABOVE);
    const steady = state.steady || !isSimulatedTimeKnown();
    state.model?.shaderInputs.setProps({
      signalRing: { ...palette, time: (shown / 1000) % wrapSeconds, steady: steady ? 1 : 0 },
    });
    super.draw(options);

    if (steady || state.timer !== undefined || state.time.isStill(target)) return;
    if ((data as readonly DataT[]).length === 0) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      this.setNeedsRedraw();
    }, FRAME_MS);
  }
}
