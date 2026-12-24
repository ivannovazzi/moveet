/**
 * The light on everything that stands up from the map: vehicles and buildings.
 *
 * One sun, a sky above and the ground's bounce below, following the simulated
 * clock. The sun keeps to the side of the map the camera looks from when north
 * is up, so the walls and flanks that face the viewer are lit at every hour; the
 * hour moves it from east to west and changes its height, strength and warmth.
 * At night the same light turns to a dim, cool one, and lamps and windows come on.
 *
 * Colours are display values and not physical ones: a white surface in full sun
 * comes out just under white, so nothing clips.
 */
import type { ShaderModule } from "@luma.gl/shadertools";
import { useSyncExternalStore } from "react";
import {
  isSimulatedTimeKnown,
  onSimulatedTimeAnchor,
  simulatedNow,
  toCalendar,
} from "@/lib/simulatedTime";

type Vec3 = [number, number, number];

// A type and not an interface: shader uniforms need an index signature.
export type MapLight = {
  /** Unit vector towards the sun: east, north, up. */
  sunDirection: Vec3;
  sunColor: Vec3;
  /** What falls on a surface facing up, and on one facing down. */
  skyColor: Vec3;
  groundColor: Vec3;
  /** 0 by day, 1 at night. */
  night: number;
};

/** Sunrise and sunset, start to end, in hours. */
const DAWN = [5.5, 7] as const;
const DUSK = [18, 19.5] as const;
const NOON = 12.5;
/** Height of the sun above the horizon, in degrees: low enough to model a wall. */
const LOW_SUN = 32;
const HIGH_SUN = 58;

const DAY = {
  sun: [0.62, 0.6, 0.55] as Vec3,
  sky: [0.5, 0.52, 0.56] as Vec3,
  ground: [0.27, 0.28, 0.31] as Vec3,
};
/** The sun when it is low. */
const GOLDEN: Vec3 = [0.66, 0.52, 0.38];
const NIGHT = {
  sun: [0.27, 0.3, 0.38] as Vec3,
  sky: [0.46, 0.48, 0.54] as Vec3,
  ground: [0.27, 0.29, 0.34] as Vec3,
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];
function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** The light at a time of day, in hours from midnight. */
export function lightAt(hour: number): MapLight {
  const night = 1 - smoothstep(...DAWN, hour) + smoothstep(...DUSK, hour);
  // -1 at sunrise, 0 at noon, 1 at sunset; the night keeps the evening's side.
  const course = Math.min(1, Math.max(-1, (hour - NOON) / 6.5));
  const height = (mix(HIGH_SUN, LOW_SUN, Math.abs(course)) * Math.PI) / 180;
  const bearing = (-course * 55 * Math.PI) / 180;
  const flat = Math.cos(height);
  return {
    sunDirection: [Math.sin(bearing) * flat, -Math.cos(bearing) * flat, Math.sin(height)],
    sunColor: mix3(mix3(DAY.sun, GOLDEN, smoothstep(0.6, 1, Math.abs(course))), NIGHT.sun, night),
    skyColor: mix3(DAY.sky, NIGHT.sky, night),
    groundColor: mix3(DAY.ground, NIGHT.ground, night),
    night,
  };
}

/** The light moves in steps this long, in hours: nothing is redrawn in between. */
const STEP_HOURS = 0.1;
const CHECK_MS = 2000;
/** What the map is lit with until the simulator has said what time it is. */
const DEFAULT_HOUR = 11;

let step = Number.NaN;
let light = lightAt(DEFAULT_HOUR);
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function refresh(): void {
  let hour = DEFAULT_HOUR;
  if (isSimulatedTimeKnown()) {
    const now = new Date(toCalendar(simulatedNow()));
    hour = now.getHours() + now.getMinutes() / 60;
  }
  const next = Math.round(hour / STEP_HOURS);
  if (next === step) return;
  step = next;
  light = lightAt(next * STEP_HOURS);
  for (const listener of listeners) listener();
}

/** Calls back when the light changes. Follows the clock while anyone listens. */
export function onMapLight(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) {
    const timer = setInterval(refresh, CHECK_MS);
    const off = onSimulatedTimeAnchor(refresh);
    stop = () => {
      clearInterval(timer);
      off();
    };
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stop?.();
    stop = null;
  };
}

/** The light right now. The same object until it changes. */
export function currentMapLight(): MapLight {
  return light;
}

export function useMapLight(): MapLight {
  return useSyncExternalStore(onMapLight, currentMapLight);
}

const GLSL = `\
layout(std140) uniform mapLightUniforms {
  vec3 sunDirection;
  vec3 sunColor;
  vec3 skyColor;
  vec3 groundColor;
  float night;
} mapLight;

vec3 mapLight_shade(vec3 color, vec3 normal) {
  vec3 ambient = mix(mapLight.groundColor, mapLight.skyColor, normal.z * 0.5 + 0.5);
  return color * (ambient + mapLight.sunColor * max(dot(normal, mapLight.sunDirection), 0.0));
}
`;

/** The light for a layer's shaders: `mapLight_shade(color, normal)`. */
export const mapLightModule = {
  name: "mapLight",
  vs: GLSL,
  fs: GLSL,
  uniformTypes: {
    sunDirection: "vec3<f32>",
    sunColor: "vec3<f32>",
    skyColor: "vec3<f32>",
    groundColor: "vec3<f32>",
    night: "f32",
  },
} as const satisfies ShaderModule<MapLight, MapLight>;
