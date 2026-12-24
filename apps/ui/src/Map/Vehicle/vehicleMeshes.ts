/**
 * Low-poly vehicle meshes for `VehicleMeshLayer`.
 *
 * Built procedurally rather than loaded from glTF: a few lofts, boxes and
 * cylinders per type keep every model under some 320 triangles, need no asset
 * pipeline, and avoid shipping a scene-graph parser to the browser for five
 * shapes we can describe in a table.
 *
 * ## Frame of reference
 *
 * `x` is starboard, `y` is forward, `z` is up, all in metres, with the origin
 * at ground level in the centre of the footprint. A mesh therefore points
 * "north" at yaw 0, which matches the compass heading the simulator sends once
 * `VehiclesLayer` negates it for deck.gl's counter-clockwise rotation.
 *
 * ## Paint and materials
 *
 * The per-instance colour is the paint, and the only per-vehicle input. A vertex
 * says how much of it shows: 1 for a body panel, 0 for glass, rubber and lamps,
 * whose own colour is baked in. The material number tells the shader what else
 * to do with the surface.
 *
 * ## Dimensions are the simulator's
 *
 * Its queues keep two metres between bumpers for these lengths, so models of
 * the same lengths never overlap in one.
 */

/** Attribute bundle in the shape `SimpleMeshLayer` accepts for its `mesh` prop. */
export interface VehicleMesh {
  attributes: {
    POSITION: { value: Float32Array; size: 3 };
    NORMAL: { value: Float32Array; size: 3 };
    COLOR_0: { value: Float32Array; size: 3 };
    /** How much of the paint shows, and the material. */
    TEXCOORD_0: { value: Float32Array; size: 2 };
  };
  indices: { value: Uint16Array; size: 1 };
  /** Outside measures, metres. */
  length: number;
  width: number;
  height: number;
}

/** What a surface is made of. The numbers are the shader's. */
export const MATERIAL = { body: 0, glass: 1, headlamp: 2, taillamp: 3, beacon: 4 } as const;

type Vec3 = [number, number, number];

interface Surface {
  color: Vec3;
  /** Share of the vehicle's paint in the colour, 0 to 1. */
  paint: number;
  material: number;
}

const painted = (tint: number): Surface => ({
  color: [tint, tint, tint],
  paint: 1,
  material: MATERIAL.body,
});
const solid = (color: Vec3, material: number = MATERIAL.body): Surface => ({
  color,
  paint: 0,
  material,
});

const PAINT = painted(1);
/** Panels low on the body and in its creases. */
const PAINT_LOW = painted(0.82);
const PAINT_ROOF = painted(1.06);
const GLASS = solid([0.09, 0.11, 0.14], MATERIAL.glass);
const RUBBER = solid([0.1, 0.105, 0.115]);
const RIM = solid([0.52, 0.54, 0.57]);
const TRIM = solid([0.17, 0.18, 0.2]);
const CHASSIS = solid([0.13, 0.135, 0.15]);
const WHITE = solid([0.9, 0.91, 0.93]);
const OFF_WHITE = solid([0.78, 0.79, 0.81]);
const HEADLAMP = solid([0.95, 0.94, 0.88], MATERIAL.headlamp);
const TAILLAMP = solid([0.62, 0.07, 0.07], MATERIAL.taillamp);
const BEACON_BLUE = solid([0.2, 0.42, 0.95], MATERIAL.beacon);
const BEACON_RED = solid([0.9, 0.16, 0.14], MATERIAL.beacon);
const RED_STRIPE = solid([0.82, 0.13, 0.13]);

interface Triangle {
  points: [Vec3, Vec3, Vec3];
  surface: Surface;
  /** Triangles of one group share smooth normals; others meet at a crease. */
  group: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};
const mid = (points: readonly Vec3[]): Vec3 => [
  points.reduce((sum, p) => sum + p[0], 0) / points.length,
  points.reduce((sum, p) => sum + p[1], 0) / points.length,
  points.reduce((sum, p) => sum + p[2], 0) / points.length,
];

/** Faces flatter to each other than this are one curved panel. */
const CREASE_COS = Math.cos((38 * Math.PI) / 180);

/** Collects the faces of one vehicle. */
export class MeshBuilder {
  private triangles: Triangle[] = [];
  private group = 0;

  /**
   * A flat face with its corners in order around it, seen from the side away
   * from `inside`. Which way round they are given does not matter: a face wound
   * the wrong way is invisible until someone culls back faces.
   */
  face(points: readonly Vec3[], inside: Vec3, surface: Surface): this {
    let ring = [...points];
    const normal = cross(sub(ring[1], ring[0]), sub(ring[2], ring[0]));
    if (dot(normal, sub(mid(ring), inside)) < 0) ring = ring.reverse();
    for (let i = 1; i < ring.length - 1; i++) {
      const triangle: Triangle["points"] = [ring[0], ring[i], ring[i + 1]];
      const area = Math.hypot(...cross(sub(ring[i], ring[0]), sub(ring[i + 1], ring[0])));
      if (area > 1e-7) this.triangles.push({ points: triangle, surface, group: this.group });
    }
    return this;
  }

  /**
   * A skin over cross-sections: `rings[i]` is the right half of the section at
   * station i, from the bottom up, mirrored to the left. `surfaces(i, k)` picks
   * the surface between stations i and i+1, on strip k of the right half; the
   * last strip is the roof, from right to left. The underside stays open, being
   * out of sight.
   */
  loft(
    stations: readonly { y: number; ring: readonly (readonly [x: number, z: number])[] }[],
    surfaces: (station: number, strip: number) => Surface,
    caps?: { front?: Surface; back?: Surface }
  ): this {
    this.group++;
    const full = stations.map(({ y, ring }) => [
      ...ring.map(([x, z]): Vec3 => [x, y, z]),
      ...[...ring].reverse().map(([x, z]): Vec3 => [-x, y, z]),
    ]);
    const strips = full[0].length - 1;
    const roof = (strips - 1) / 2;
    for (let i = 0; i < full.length - 1; i++) {
      const [a, b] = [full[i], full[i + 1]];
      const inside = mid([...a, ...b]);
      for (let k = 0; k < strips; k++) {
        const strip = k <= roof ? k : strips - 1 - k;
        this.face([a[k], b[k], b[k + 1], a[k + 1]], inside, surfaces(i, strip));
      }
    }
    const inside = mid(full.flat());
    if (caps?.back) this.cap(full[0], inside, caps.back);
    if (caps?.front) this.cap(full[full.length - 1], inside, caps.front);
    return this;
  }

  private cap(ring: readonly Vec3[], inside: Vec3, surface: Surface): void {
    this.group++;
    this.face(ring, inside, surface);
  }

  /** An upright box without its underside, narrowed towards the top by `taper`. */
  box(
    [cx, cy, z]: Vec3,
    [sx, sy, sz]: Vec3,
    surface: Surface,
    { top = surface, taper = 0 }: { top?: Surface; taper?: number } = {}
  ): this {
    this.group++;
    const ring = (half: number, height: number): Vec3[] => [
      [cx - sx / 2 + half, cy - sy / 2 + half, height],
      [cx + sx / 2 - half, cy - sy / 2 + half, height],
      [cx + sx / 2 - half, cy + sy / 2 - half, height],
      [cx - sx / 2 + half, cy + sy / 2 - half, height],
    ];
    const low = ring(0, z);
    const high = ring(taper, z + sz);
    const inside: Vec3 = [cx, cy, z + sz / 2];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.face([low[i], low[j], high[j], high[i]], inside, surface);
    }
    return this.face(high, inside, top);
  }

  /** A wheel standing on the ground, its hub on the outer side. */
  wheel(x: number, y: number, radius: number, width: number, sides = 10): this {
    this.group++;
    const out = Math.sign(x) || 1;
    const outer = x + (out * width) / 2;
    const inner = x - (out * width) / 2;
    const at = (r: number, px: number): Vec3[] =>
      Array.from({ length: sides }, (_, i) => {
        const angle = ((i + 0.5) * 2 * Math.PI) / sides;
        return [px, y + Math.sin(angle) * r, radius + 0.01 + Math.cos(angle) * r];
      });
    const hub: Vec3 = [x, y, radius];
    const [rimOut, rimIn] = [at(radius, outer), at(radius, inner)];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      // Only what can be seen: the tread from the top down to the hub's height.
      if (Math.max(rimOut[i][2], rimOut[j][2]) < radius * 0.6) continue;
      this.face([rimOut[i], rimOut[j], rimIn[j], rimIn[i]], hub, RUBBER);
    }
    this.group++;
    this.face(rimOut, [x - out, y, radius], RUBBER);
    this.group++;
    this.face(at(radius * 0.58, outer + out * 0.012), [x - out, y, radius], RIM);
    return this;
  }

  /** The same wheels on both sides, one pair per axle. */
  axles(track: number, axles: readonly number[], radius: number, width: number): this {
    for (const y of axles) {
      this.wheel(track, y, radius, width);
      this.wheel(-track, y, radius, width);
    }
    return this;
  }

  /** A pair of thin panels standing proud of the nose (`facing` 1) or tail (-1). */
  lamps(x: number, y: number, z: number, size: [number, number], facing: 1 | -1): this {
    const [w, h] = size;
    const surface = facing > 0 ? HEADLAMP : TAILLAMP;
    for (const side of [-1, 1]) {
      this.group++;
      const cx = side * x;
      const corner = (dx: number, dz: number): Vec3 => [
        cx + (dx * w) / 2,
        // The top leans back a little, so that it shows from above.
        y - facing * (dz > 0 ? 0.09 : 0),
        z + (dz * h) / 2,
      ];
      this.face(
        [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
        [cx, y - facing * 2, z],
        surface
      );
    }
    return this;
  }

  build(): VehicleMesh {
    const normals = this.triangles.map(({ points: [a, b, c] }) => cross(sub(b, a), sub(c, a)));
    // Normals are averaged over the faces that meet in a point, within a group
    // and up to a crease, weighted by area.
    const meeting = new Map<string, number[]>();
    const key = (group: number, p: Vec3) => `${group}:${p.map((v) => v.toFixed(4)).join(",")}`;
    this.triangles.forEach(({ points, group }, t) => {
      for (const p of points) {
        const k = key(group, p);
        const there = meeting.get(k);
        if (there) there.push(t);
        else meeting.set(k, [t]);
      }
    });

    const vertices = new Map<string, number>();
    const [position, normal, color, texCoord, index]: number[][] = [[], [], [], [], []];
    this.triangles.forEach(({ points, surface, group }, t) => {
      const own = unit(normals[t]);
      for (const p of points) {
        const sum: Vec3 = [0, 0, 0];
        for (const other of meeting.get(key(group, p)) as number[]) {
          if (dot(unit(normals[other]), own) < CREASE_COS) continue;
          sum[0] += normals[other][0];
          sum[1] += normals[other][1];
          sum[2] += normals[other][2];
        }
        const n = unit(sum);
        const row = [...p, ...n, ...surface.color, surface.paint, surface.material];
        const id = row.map((v) => v.toFixed(4)).join();
        let at = vertices.get(id);
        if (at === undefined) {
          at = vertices.size;
          vertices.set(id, at);
          position.push(...p);
          normal.push(...n);
          color.push(...surface.color);
          texCoord.push(surface.paint, surface.material);
        }
        index.push(at);
      }
    });

    const extent = (axis: number) => {
      let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (let i = axis; i < position.length; i += 3) {
        low = Math.min(low, position[i]);
        high = Math.max(high, position[i]);
      }
      return high - low;
    };
    return {
      attributes: {
        POSITION: { value: new Float32Array(position), size: 3 },
        NORMAL: { value: new Float32Array(normal), size: 3 },
        COLOR_0: { value: new Float32Array(color), size: 3 },
        TEXCOORD_0: { value: new Float32Array(texCoord), size: 2 },
      },
      indices: { value: new Uint16Array(index), size: 1 },
      length: extent(1),
      width: extent(0),
      height: extent(2),
    };
  }
}

/**
 * Overall length of the `car` model. Everything else is sized against this:
 * `VehiclesLayer` scales the whole set so a car covers the same number of
 * screen pixels as its sprite, which keeps the 2D and 3D views swapping without
 * a jump in apparent size.
 */
export const MESH_REFERENCE_LENGTH_M = 4.5;

/** A car body's section: sill, waist, shoulder, bonnet edge. */
const carRing = (
  half: number,
  waist: number,
  deck: number,
  bottom = 0.24
): (readonly [number, number])[] => [
  [half * 0.94, bottom],
  [half, waist],
  [half * 0.95, deck - 0.05],
  [half * 0.78, deck],
];

function car(): VehicleMesh {
  const mesh = new MeshBuilder();
  mesh.loft(
    [
      { y: -2.25, ring: carRing(0.74, 0.55, 0.82, 0.36) },
      { y: -2.08, ring: carRing(0.84, 0.58, 0.94) },
      { y: -1.45, ring: carRing(0.9, 0.6, 0.97) },
      { y: 0.75, ring: carRing(0.9, 0.6, 0.95) },
      { y: 1.6, ring: carRing(0.88, 0.58, 0.86) },
      { y: 2.1, ring: carRing(0.8, 0.52, 0.73) },
      { y: 2.25, ring: carRing(0.68, 0.48, 0.62, 0.32) },
    ],
    (_, strip) => (strip === 0 ? PAINT_LOW : PAINT),
    { front: TRIM, back: PAINT_LOW }
  );
  // The cabin: glass all round under a painted roof.
  mesh.loft(
    [
      {
        y: -1.78,
        ring: [
          [0.72, 0.93],
          [0.7, 0.95],
          [0.66, 0.96],
        ],
      },
      {
        y: -1.12,
        ring: [
          [0.79, 0.93],
          [0.63, 1.36],
          [0.56, 1.4],
        ],
      },
      {
        y: -0.3,
        ring: [
          [0.8, 0.93],
          [0.64, 1.41],
          [0.57, 1.45],
        ],
      },
      {
        y: 0.22,
        ring: [
          [0.8, 0.93],
          [0.63, 1.38],
          [0.56, 1.42],
        ],
      },
      {
        y: 1.05,
        ring: [
          [0.76, 0.9],
          [0.72, 0.92],
          [0.68, 0.93],
        ],
      },
    ],
    (station, strip) => {
      if (strip === 0) return GLASS;
      return station === 1 || station === 2 ? PAINT_ROOF : GLASS;
    }
  );
  return mesh
    .axles(0.8, [1.38, -1.36], 0.32, 0.22)
    .lamps(0.55, 2.24, 0.62, [0.34, 0.14], 1)
    .lamps(0.6, -2.26, 0.74, [0.32, 0.14], -1)
    .build();
}

function truck(): VehicleMesh {
  const mesh = new MeshBuilder();
  mesh.box([0, -0.35, 0.5], [0.95, 7.1, 0.42], CHASSIS);
  // Cab over engine, the screen raked and wrapped a little.
  mesh.loft(
    [
      {
        y: 2.0,
        ring: [
          [1.12, 0.5],
          [1.15, 1.3],
          [1.12, 2.3],
          [1.0, 2.42],
        ],
      },
      {
        y: 3.3,
        ring: [
          [1.12, 0.5],
          [1.15, 1.3],
          [1.1, 2.3],
          [0.98, 2.42],
        ],
      },
      {
        y: 3.75,
        ring: [
          [1.1, 0.46],
          [1.14, 1.32],
          [1.04, 2.18],
          [0.92, 2.26],
        ],
      },
      {
        y: 3.98,
        ring: [
          [1.05, 0.44],
          [1.08, 1.3],
          [1.06, 1.32],
          [1.0, 1.34],
        ],
      },
    ],
    (station, strip) => {
      if (station === 2) return strip === 0 ? PAINT : GLASS;
      if (station === 1 && strip === 1) return GLASS;
      return strip === 3 ? PAINT_ROOF : PAINT;
    },
    { front: PAINT_LOW, back: PAINT_LOW }
  );
  // The load: a pale box, trimmed in the paint along its foot.
  mesh.box([0, -1.15, 0.92], [2.4, 5.66, 0.2], PAINT);
  mesh.box([0, -1.15, 1.12], [2.44, 5.7, 2.03], OFF_WHITE, { top: WHITE, taper: 0.03 });
  return mesh
    .axles(1.0, [2.95, -2.05, -3.05], 0.46, 0.3)
    .lamps(0.8, 3.995, 0.76, [0.36, 0.18], 1)
    .lamps(0.95, -4.01, 0.8, [0.34, 0.16], -1)
    .build();
}

function bus(): VehicleMesh {
  const mesh = new MeshBuilder();
  const ring = (half: number, top: number): (readonly [number, number])[] => [
    [half * 0.98, 0.36],
    [half, 1.28],
    [half * 0.97, 2.42],
    [half * 0.95, top - 0.14],
    [half * 0.82, top],
  ];
  mesh.loft(
    [
      { y: -5.98, ring: ring(1.16, 2.86) },
      { y: -5.75, ring: ring(1.25, 3.0) },
      { y: 5.45, ring: ring(1.25, 3.0) },
      { y: 5.85, ring: ring(1.22, 2.9) },
      { y: 5.98, ring: ring(1.12, 2.74) },
    ],
    (_, strip) => {
      if (strip === 1) return GLASS;
      if (strip === 0) return PAINT;
      return strip === 4 ? PAINT_ROOF : PAINT;
    },
    { front: PAINT, back: PAINT_LOW }
  );
  // Windscreen and rear window.
  mesh.face(
    [
      [-1.02, 6.0, 1.15],
      [1.02, 6.0, 1.15],
      [0.98, 5.99, 2.45],
      [-0.98, 5.99, 2.45],
    ],
    [0, 0, 1.5],
    GLASS
  );
  mesh.face(
    [
      [-0.95, -6.0, 1.45],
      [0.95, -6.0, 1.45],
      [0.9, -5.99, 2.4],
      [-0.9, -5.99, 2.4],
    ],
    [0, 0, 1.5],
    GLASS
  );
  // Pillars break up the long window band.
  for (const y of [-4.2, -2.4, -0.6, 1.2, 3.0, 4.6]) {
    for (const side of [-1, 1]) {
      mesh.face(
        [
          [side * 1.256, y - 0.09, 1.26],
          [side * 1.256, y + 0.09, 1.26],
          [side * 1.222, y + 0.09, 2.44],
          [side * 1.222, y - 0.09, 2.44],
        ],
        [0, y, 1.5],
        PAINT_LOW
      );
    }
  }
  return mesh
    .box([0, 2.6, 2.98], [1.5, 1.9, 0.2], OFF_WHITE, { taper: 0.08 })
    .box([0, -3.2, 2.98], [1.5, 1.9, 0.2], OFF_WHITE, { taper: 0.08 })
    .axles(1.13, [3.5, -3.1], 0.48, 0.28)
    .lamps(0.82, 6.02, 0.72, [0.4, 0.18], 1)
    .lamps(0.9, -6.02, 0.86, [0.3, 0.24], -1)
    .build();
}

function motorcycle(): VehicleMesh {
  const mesh = new MeshBuilder();
  mesh.wheel(0.001, 0.72, 0.31, 0.12, 10).wheel(0.001, -0.74, 0.31, 0.15, 10);
  mesh.wheel(-0.001, 0.72, 0.31, 0.12, 10).wheel(-0.001, -0.74, 0.31, 0.15, 10);
  // Tank, seat and tail.
  mesh.loft(
    [
      {
        y: -1.05,
        ring: [
          [0.06, 0.66],
          [0.1, 0.74],
          [0.06, 0.78],
        ],
      },
      {
        y: -0.4,
        ring: [
          [0.15, 0.42],
          [0.18, 0.7],
          [0.12, 0.78],
        ],
      },
      {
        y: 0.12,
        ring: [
          [0.17, 0.36],
          [0.21, 0.74],
          [0.13, 0.94],
        ],
      },
      {
        y: 0.5,
        ring: [
          [0.14, 0.42],
          [0.18, 0.78],
          [0.11, 0.94],
        ],
      },
      {
        y: 0.78,
        ring: [
          [0.07, 0.6],
          [0.11, 0.8],
          [0.07, 0.9],
        ],
      },
    ],
    () => PAINT,
    { front: HEADLAMP, back: TAILLAMP }
  );
  mesh.box([0, 0.52, 0.96], [0.78, 0.09, 0.07], TRIM);
  // The rider, leaning forward, and a helmet in the paint.
  mesh.loft(
    [
      {
        y: -0.44,
        ring: [
          [0.2, 0.76],
          [0.24, 1.0],
          [0.14, 1.28],
        ],
      },
      {
        y: -0.12,
        ring: [
          [0.24, 0.78],
          [0.27, 1.2],
          [0.17, 1.42],
        ],
      },
      {
        y: 0.12,
        ring: [
          [0.17, 0.9],
          [0.21, 1.2],
          [0.12, 1.36],
        ],
      },
    ],
    () => TRIM,
    { front: TRIM, back: TRIM }
  );
  mesh.loft(
    [
      {
        y: -0.15,
        ring: [
          [0.08, 1.4],
          [0.11, 1.52],
          [0.06, 1.62],
        ],
      },
      {
        y: 0.0,
        ring: [
          [0.12, 1.38],
          [0.15, 1.54],
          [0.08, 1.68],
        ],
      },
      {
        y: 0.15,
        ring: [
          [0.08, 1.42],
          [0.11, 1.52],
          [0.06, 1.62],
        ],
      },
    ],
    () => PAINT_ROOF,
    { front: GLASS, back: PAINT_ROOF }
  );
  return mesh.build();
}

function ambulance(): VehicleMesh {
  const mesh = new MeshBuilder();
  // Bonnet and cab of a van, in one skin.
  mesh.loft(
    [
      {
        y: 0.95,
        ring: [
          [0.98, 0.4],
          [1.0, 1.1],
          [0.92, 1.98],
          [0.8, 2.08],
        ],
      },
      {
        y: 1.6,
        ring: [
          [0.98, 0.4],
          [1.0, 1.1],
          [0.88, 1.92],
          [0.76, 2.02],
        ],
      },
      {
        y: 2.3,
        ring: [
          [0.97, 0.38],
          [0.99, 1.08],
          [0.94, 1.14],
          [0.82, 1.2],
        ],
      },
      {
        y: 2.85,
        ring: [
          [0.92, 0.38],
          [0.95, 0.86],
          [0.88, 0.98],
          [0.76, 1.02],
        ],
      },
      {
        y: 3.0,
        ring: [
          [0.8, 0.42],
          [0.84, 0.7],
          [0.78, 0.8],
          [0.68, 0.84],
        ],
      },
    ],
    (station, strip) => {
      if (station <= 1 && strip === 1) return GLASS;
      if (station === 1 && strip >= 2) return GLASS;
      return strip === 0 ? PAINT : PAINT_ROOF;
    },
    { front: TRIM }
  );
  // The patient compartment: white, with the paint as a band round it.
  mesh.box([0, -1.02, 0.42], [2.08, 3.96, 0.46], WHITE);
  mesh.box([0, -1.02, 0.88], [2.1, 3.98, 0.34], PAINT);
  mesh.box([0, -1.02, 1.22], [2.08, 3.96, 1.26], WHITE, { taper: 0.05 });
  // A cross on the roof, and the lights over the cab.
  mesh.box([0, -1.1, 2.47], [0.36, 1.5, 0.025], RED_STRIPE);
  mesh.box([0, -1.1, 2.47], [1.3, 0.42, 0.03], RED_STRIPE);
  mesh.box([-0.42, 1.12, 2.06], [0.66, 0.26, 0.16], BEACON_BLUE, { taper: 0.03 });
  mesh.box([0.42, 1.12, 2.06], [0.66, 0.26, 0.16], BEACON_RED, { taper: 0.03 });
  return mesh
    .axles(0.89, [2.05, -1.75], 0.37, 0.25)
    .lamps(0.62, 3.01, 0.72, [0.34, 0.16], 1)
    .lamps(0.86, -3.02, 0.95, [0.22, 0.36], -1)
    .build();
}

/**
 * One mesh per vehicle type. Built eagerly: the whole set is a few thousand
 * floats, and building it lazily would only move the cost to the first frame
 * a given type appears on, which is exactly the frame that can least afford it.
 */
export const VEHICLE_MESHES: Record<string, VehicleMesh> = {
  car: car(),
  truck: truck(),
  bus: bus(),
  motorcycle: motorcycle(),
  ambulance: ambulance(),
};

/** The types that have their own mesh, in a stable order for layer ids. */
export const MESH_VEHICLE_TYPES = Object.keys(VEHICLE_MESHES);

/** Unknown/missing types fall back to the car, as the sprite atlas does. */
export const FALLBACK_MESH_TYPE = "car";

export function meshTypeFor(vehicleType: string | undefined): string {
  return vehicleType && vehicleType in VEHICLE_MESHES ? vehicleType : FALLBACK_MESH_TYPE;
}
