/**
 * The traffic light in 3D: how large, how visible and how far leant back the map
 * shows it, and its model.
 *
 * The frame of reference is that of the vehicle models: metres, `y` forward,
 * `z` up, the foot of the pole at the origin. The front looks back at the
 * drivers who come up to it.
 */
import { resolveMapColor } from "@/lib/mapColor";
import { metersPerPixelAt, vehicleScale } from "../Vehicle/vehicleAppearance";
import { MESH_REFERENCE_LENGTH_M } from "../Vehicle/vehicleMeshes";
import { SIGNAL_TOKENS, type SignalColor } from "./signalHeads";

/** The lamps from the top down. A lamp's number, from 1, is what `getLit` says is lit. */
const LAMPS: readonly SignalColor[] = ["red", "amber", "green"];

export const lampOf = (color: SignalColor): number => LAMPS.indexOf(color) + 1;

/**
 * What a vertex belongs to: one of these plus the number of its lamp. Glow is the
 * light of a lamp on the sides and the back of the housing, where it cannot be
 * seen itself; without that light it looks like the rest of the housing. The halo
 * is a disc that always faces the camera, around the lamp that is lit.
 */
export const PART = { lamp: 0, glow: 4, halo: 8 } as const;

type Vec3 = [number, number, number];

/** From here in the lights are there: they come in just before vehicles become models. */
export const SIGNALS_FADE = { from: 15.25, to: 15.75 } as const;

/** How visible the lights are at a zoom, 0 to 1. The markers have the rest. */
export function signalOpacity(zoom: number): number {
  const t = (zoom - SIGNALS_FADE.from) / (SIGNALS_FADE.to - SIGNALS_FADE.from);
  const within = Math.min(1, Math.max(0, t));
  return within * within * (3 - 2 * within);
}

/** How many times its true size a signal is drawn: as many as a car in the same view. */
export function signalScale(zoom: number, latitude: number): number {
  return vehicleScale(MESH_REFERENCE_LENGTH_M, zoom, metersPerPixelAt(zoom, latitude));
}

/** From this pitch on a signal stands upright; it lies back as the camera gets above it. */
const UPRIGHT_PITCH = 35;
const LYING_DEG = 72;

/**
 * How far a signal leans back, in radians. From above a pole hides its own lamps,
 * so there it lies on its back along its lane, and gets up as the camera leans.
 */
export function signalLean(pitch: number): number {
  return ((1 - Math.min(1, Math.max(0, pitch / UPRIGHT_PITCH))) * LYING_DEG * Math.PI) / 180;
}

/** A little over the length of a car, and stout, so that the lamps can be made out beside one. */
export const SIGNAL_HEIGHT_M = 4.85;
/** Half its width and depth, and how much of each end is domed. */
const HOUSING = { x: 0.52, y: 0.38, bottom: 2.6, dome: 0.28 };
export const HOUSING_HALF_WIDTH_M = HOUSING.x;
const LAMP = { radius: 0.275, spacing: 0.63 };
/** Radius of the halo: one and a half times as wide as the housing. */
export const HALO_M = 0.78;
const BEZEL = { radius: 0.31, front: 0.45 };
const VISOR = { length: 0.2, from: 0.08 * Math.PI, to: 0.92 * Math.PI };

const HOUSING_COLOR: Vec3 = [0.5, 0.55, 0.67];
const POLE_COLOR: Vec3 = [0.62, 0.65, 0.72];
const BLACK: Vec3 = [0.07, 0.08, 0.1];

/** The colours of the theme are soft, for text and icons. A lamp shines in a purer one. */
const LAMP_PURITY = 2.2;
function pure([r, g, b]: readonly number[]): Vec3 {
  const grey = 0.3 * r + 0.59 * g + 0.11 * b;
  const channel = (c: number) => Math.min(1, Math.max(0, (grey + (c - grey) * LAMP_PURITY) / 255));
  return [channel(r), channel(g), channel(b)];
}

interface Values<T> {
  value: T;
  size: number;
}

export type SignalMesh = {
  positions: Values<Float32Array>;
  normals: Values<Float32Array>;
  colors: Values<Float32Array>;
  /** Per vertex how much of the light of its lamp it has, 0 to 1, and its part. */
  texCoords: Values<Float32Array>;
  indices: Values<Uint16Array>;
};

interface Skin {
  color: Vec3;
  part?: number;
  /** See `SignalMesh.texCoords`, by the place on the surface. */
  strength?: (u: number, v: number) => number;
}

/** Curved surfaces with the normals of the curve, so that few triangles look round. */
class Surfaces {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly parts: number[] = [];
  private readonly indices: number[] = [];

  /**
   * The surface `at` gives for u and v from 0 to 1, in so many steps of each. Its
   * normals point away from `inside`.
   */
  add(
    at: (u: number, v: number) => Vec3,
    [uSteps, vSteps]: [number, number],
    inside: Vec3,
    { color, part = 0, strength = () => 1 }: Skin
  ): void {
    const first = this.positions.length / 3;
    const step = 1e-3;
    for (let i = 0; i <= uSteps; i++) {
      for (let j = 0; j <= vSteps; j++) {
        const [u, v] = [i / uSteps, j / vSteps];
        const point = at(u, v);
        // Not quite at the edges, where a dome comes together in one point.
        const nu = Math.min(1 - 2 * step, Math.max(2 * step, u));
        const [a, b] = [at(nu - step, v), at(nu + step, v)];
        const [c, d] = [at(nu, v - step), at(nu, v + step)];
        const [e, f] = [0, 1, 2]
          .map((k) => [b[k] - a[k], d[k] - c[k]])
          .reduce<[number[], number[]]>(
            ([s, t], [x, y]) => [
              [...s, x],
              [...t, y],
            ],
            [[], []]
          );
        const normal = [
          e[1] * f[2] - e[2] * f[1],
          e[2] * f[0] - e[0] * f[2],
          e[0] * f[1] - e[1] * f[0],
        ];
        const out = normal.reduce((sum, n, k) => sum + n * (point[k] - inside[k]), 0);
        const length = (Math.hypot(...normal) || 1) * (out < 0 ? -1 : 1);
        this.positions.push(...point);
        this.normals.push(...normal.map((n) => n / length));
        this.colors.push(...color);
        this.parts.push(strength(u, v), part);
        if (i === uSteps || j === vSteps) continue;
        const corner = first + i * (vSteps + 1) + j;
        const next = corner + vSteps + 1;
        this.indices.push(corner, next, corner + 1, corner + 1, next, next + 1);
      }
    }
  }

  /** A disc of radius 1 in the normals, all of it at `center`; the strength falls to its rim. */
  addDisc(center: Vec3, corners: number, color: Vec3, part: number): void {
    const first = this.positions.length / 3;
    for (let i = 0; i <= corners; i++) {
      const angle = (i / corners) * 2 * Math.PI;
      this.positions.push(...center);
      this.normals.push(...(i === 0 ? [0, 0, 0] : [Math.cos(angle), Math.sin(angle), 0]));
      this.colors.push(...color);
      this.parts.push(i === 0 ? 1 : 0, part);
      if (i > 0) this.indices.push(first, first + i, first + (i % corners) + 1);
    }
  }

  build(): SignalMesh {
    return {
      positions: { value: new Float32Array(this.positions), size: 3 },
      normals: { value: new Float32Array(this.normals), size: 3 },
      colors: { value: new Float32Array(this.colors), size: 3 },
      texCoords: { value: new Float32Array(this.parts), size: 2 },
      indices: { value: new Uint16Array(this.indices), size: 1 },
    };
  }
}

/** Something round about the pole: its radius at each height, from the ground up. */
const turned =
  (profile: readonly (readonly [z: number, radius: number])[]) =>
  (u: number, v: number): Vec3 => {
    const at = Math.min(Math.max(u, 0) * (profile.length - 1), profile.length - 1 - 1e-9);
    const [low, high] = [profile[Math.floor(at)], profile[Math.floor(at) + 1]];
    const t = at - Math.floor(at);
    const radius = low[1] + (high[1] - low[1]) * t;
    const angle = v * 2 * Math.PI;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius, low[0] + (high[0] - low[0]) * t];
  };

/** The outline of the housing, seen from above: between an ellipse and a rectangle. */
const ROUNDNESS = 2 / 2.8;
function outline(angle: number, size: number): [number, number] {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [
    Math.sign(cos) * Math.abs(cos) ** ROUNDNESS * HOUSING.x * size,
    Math.sign(sin) * Math.abs(sin) ** ROUNDNESS * HOUSING.y * size,
  ];
}

export function createSignalMesh(): SignalMesh {
  const mesh = new Surfaces();
  const { bottom, dome } = HOUSING;
  const top = SIGNAL_HEIGHT_M;
  const middle = (bottom + top) / 2;

  const pole = { color: POLE_COLOR };
  mesh.add(
    turned([
      [0, 0.24],
      [0.07, 0.22],
      [0.15, 0.1],
      [0.2, 0.075],
    ]),
    [3, 10],
    [0, 0, 0.05],
    pole
  );
  mesh.add(
    turned([
      [0.2, 0.075],
      [bottom - 0.1, 0.075],
    ]),
    [1, 8],
    [0, 0, 1.5],
    pole
  );
  mesh.add(
    turned([
      [bottom - 0.16, 0.075],
      [bottom - 0.12, 0.14],
      [bottom + 0.06, 0.17],
    ]),
    [2, 10],
    [0, 0, bottom],
    pole
  );

  // Up over the lower dome, the straight middle, and the upper dome.
  const DOME = 0.36;
  mesh.add(
    (u, v) => {
      const end = u < DOME ? 1 - u / DOME : u > 1 - DOME ? (u - 1 + DOME) / DOME : 0;
      const turn = (Math.min(1, end) * Math.PI) / 2;
      const [x, y] = outline(v * 2 * Math.PI, Math.cos(turn) ** 0.8);
      const rise = Math.sin(turn) * dome;
      const z =
        u < DOME
          ? bottom + dome - rise
          : u > 1 - DOME
            ? top - dome + rise
            : bottom + dome + ((u - DOME) / (1 - 2 * DOME)) * (top - bottom - 2 * dome);
      return [x, y, z];
    },
    [9, 16],
    [0, 0, middle],
    { color: HOUSING_COLOR }
  );

  LAMPS.forEach((color) => {
    const lamp = lampOf(color);
    const up = middle + (2 - lamp) * LAMP.spacing;
    const light = pure(resolveMapColor(SIGNAL_TOKENS[color]));
    const ring = (radius: number, y: number, angle: number): Vec3 => [
      Math.cos(angle) * radius,
      -y,
      up + Math.sin(angle) * radius,
    ];

    // The bezel: out of the housing, round, and in again to the lens.
    const rim = [
      [BEZEL.radius, 0.2],
      [BEZEL.radius, BEZEL.front - 0.02],
      [BEZEL.radius - 0.02, BEZEL.front],
      [LAMP.radius - 0.01, BEZEL.front - 0.02],
    ];
    mesh.add(
      (u, v) => {
        const at = Math.min(Math.max(u, 0) * 3, 3 - 1e-9);
        const [a, b] = [rim[Math.floor(at)], rim[Math.floor(at) + 1]];
        const t = at % 1;
        return ring(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, v * 2 * Math.PI);
      },
      [3, 16],
      [0, 0, up],
      { color: BLACK }
    );
    // The lens, domed; brightest in its middle.
    mesh.add(
      (u, v) => ring(LAMP.radius * u, BEZEL.front - 0.02 + 0.1 * (1 - u * u), v * 2 * Math.PI),
      [2, 16],
      [0, 0, up],
      { color: light, part: PART.lamp + lamp, strength: (u) => 1 - u }
    );
    // The visor: longest over the top, running out at the sides.
    mesh.add(
      (u, v) => {
        const angle = VISOR.from + v * (VISOR.to - VISOR.from);
        const reach = VISOR.length * Math.sin(angle) ** 0.7;
        return ring(BEZEL.radius + 0.004, BEZEL.front - 0.03 + u * reach, angle);
      },
      [1, 8],
      [0, -BEZEL.front, up],
      { color: BLACK }
    );
    // The glow: a band that follows the housing round its sides and back.
    mesh.add(
      (u, v) => {
        const [x, y] = outline((-0.12 + v * 1.24) * Math.PI, 1.012 + 0.03 * Math.sin(u * Math.PI));
        return [x, y, up + (u - 0.5) * 0.34];
      },
      [2, 10],
      [0, 0, up],
      {
        color: light,
        part: PART.glow + lamp,
        strength: (u, v) => Math.sin(u * Math.PI) ** 0.7 * Math.min(1, 8 * Math.min(v, 1 - v)),
      }
    );
    // The halo: every vertex at the lamp, its place on the disc in the normal.
    mesh.addDisc([0, -BEZEL.front, up], 12, light, PART.halo + lamp);
  });
  return mesh.build();
}

export const GLOW_BASE_COLOR = HOUSING_COLOR;
