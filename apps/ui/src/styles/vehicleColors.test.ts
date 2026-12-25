import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_EYES, difference, fromBytes, over, readToken, toBytes, type Rgb } from "@/test/color";
import { IDLE_ICON_ALPHA, MESH_PAINTS } from "@/Map/Vehicle/vehicleAppearance";
import { dotSprite, parseColor, VehicleIconAtlasManager } from "@/Map/Vehicle/vehicleIconAtlas";
import { MATERIAL, MESH_VEHICLE_TYPES, VEHICLE_MESHES } from "@/Map/Vehicle/vehicleMeshes";

/**
 * Green, amber and red on the map say how the traffic runs. Whatever a vehicle
 * is drawn as, it must not look like a piece of that, also to colour blind eyes.
 */
const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");
const token = (name: string) => readToken(css, name);

const TRAFFIC = ["free", "slow", "heavy", "jam", "closed"].map((level) =>
  token(`--color-traffic-${level}`)
);
const TYPES = ["car", "truck", "motorcycle", "ambulance", "bus"];
const colorOf = (type: string) => token(`--color-vehicle-${type}`);
const GROUND = token("--color-map-land-built");

/** What two colours have to be apart to be told apart safely. */
const SAFE = 8;

const fromTraffic = (color: Rgb) =>
  Math.min(
    ...ALL_EYES.flatMap((eyes) => TRAFFIC.map((traffic) => difference(color, traffic, eyes)))
  );

describe.each(TYPES)("the colour of a %s", (type) => {
  it("is none of the traffic colours, moving or standing", () => {
    expect(fromTraffic(colorOf(type))).toBeGreaterThanOrEqual(SAFE + 1.5);
    const idle = over(colorOf(type), GROUND, IDLE_ICON_ALPHA / 255);
    expect(fromTraffic(idle)).toBeGreaterThanOrEqual(SAFE);
  });

  it("is plainly another one to most eyes", () => {
    for (const traffic of TRAFFIC) {
      expect(difference(colorOf(type), traffic)).toBeGreaterThanOrEqual(2 * SAFE);
    }
  });

  it("stays clear of them on the paint of a 3D vehicle", () => {
    const [r, g, b] = toBytes(colorOf(type));
    for (const paint of MESH_PAINTS) {
      const mixed = [r, g, b].map((channel, i) => paint[i] * 0.4 + channel * 0.6);
      for (const traffic of TRAFFIC) {
        expect(difference(fromBytes(mixed), traffic)).toBeGreaterThanOrEqual(SAFE);
      }
    }
  });

  it("is told apart from the other types", () => {
    for (const other of TYPES.filter((name) => name !== type)) {
      for (const eyes of ALL_EYES) {
        expect(difference(colorOf(type), colorOf(other), eyes)).toBeGreaterThanOrEqual(SAFE + 2);
      }
    }
  });
});

describe("the drawings of the vehicles", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(TYPES)("%s: puts none of the traffic colours in its sprite or its dot", (type) => {
    const painted: string[] = [];
    vi.stubGlobal("Path2D", class {});
    const context = {
      set fillStyle(style: unknown) {
        if (typeof style === "string") painted.push(style);
      },
      createLinearGradient: () => ({
        addColorStop: (_at: number, color: string) => painted.push(color),
      }),
    };
    const canvas = new Proxy(context, {
      get: (target, name) => Reflect.get(target, name) ?? (() => {}),
      set: (target, name, value) => Reflect.set(target, name, value) || true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(canvas as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("");
    const atlas = new VehicleIconAtlasManager();
    const color = `rgb(${toBytes(colorOf(type)).join(", ")})`;
    atlas.register(type, color);
    atlas.register(dotSprite(type), color);
    atlas.build();
    vi.unstubAllGlobals();

    expect(painted).toContain(color);
    for (const fill of painted) {
      for (const traffic of TRAFFIC) {
        expect(difference(fromBytes(parseColor(fill)), traffic), fill).toBeGreaterThanOrEqual(SAFE);
      }
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: has red on its 3D model for the tail lamps only", (type) => {
    const { COLOR_0, TEXCOORD_0 } = VEHICLE_MESHES[type].attributes;
    for (let i = 0; i < COLOR_0.value.length / 3; i++) {
      const [r, g, b] = COLOR_0.value.subarray(i * 3, i * 3 + 3);
      if (r > 2 * Math.max(g, b)) {
        expect(Math.max(TEXCOORD_0.value[i * 2], TEXCOORD_0.value[i * 2 + 1])).toBe(
          MATERIAL.taillamp
        );
      }
    }
  });

  it("gives every type a dot of its own shape", () => {
    expect(new Set(TYPES.map(dotSprite)).size).toBe(TYPES.length);
    expect(dotSprite("hovercraft")).toBe(dotSprite("car"));
  });
});
