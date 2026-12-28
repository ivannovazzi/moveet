import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Device } from "@luma.gl/core";
import { GroundFrame } from "./groundFrame";
import { HeatField } from "./heatField";

/** Everything made on the GPU that has not been destroyed. */
const { alive } = vi.hoisted(() => ({ alive: new Set<object>() }));

vi.mock("@luma.gl/engine", () => ({
  Model: class {
    shaderInputs = { setProps: vi.fn() };
    setAttributes = vi.fn();
    setInstanceCount = vi.fn();
    draw = vi.fn();
    constructor() {
      alive.add(this);
    }
    destroy() {
      alive.delete(this);
    }
  },
}));

import { HeatTextures } from "./heatTextures";

function fakeDevice(floats: boolean) {
  const made = (props: object) => {
    const resource = {
      ...props,
      write: vi.fn(),
      writeData: vi.fn(),
      destroy: () => alive.delete(resource),
    };
    alive.add(resource);
    return resource;
  };
  return {
    features: { has: () => floats },
    createTexture: vi.fn(made),
    createFramebuffer: vi.fn(made),
    createBuffer: vi.fn(made),
    beginRenderPass: vi.fn(() => ({ end: vi.fn() })),
    submit: vi.fn(),
  };
}

const frame = new GroundFrame(
  [
    [10, 45],
    [10.127, 45.09],
  ],
  0
);

function takeStep(field: HeatField, slots: number) {
  const at = new Float64Array([45.04, 10.06]);
  const store = {
    slots,
    infoAt: () => ({}) as never,
    standing: new Uint8Array(slots),
    motion: { at, locate: () => true } as never,
  };
  const filter = { hidden: new Uint8Array(slots), mark: new Uint8Array(slots) };
  field.begin(1000, slots);
  field.collect(store, filter, slots);
  field.finish();
}
const WINDOW = { west: 0, south: 0, east: 1, north: 1 };

describe.each([
  ["with float textures", true],
  ["without float textures", false],
])("HeatTextures %s", (_, floats) => {
  beforeEach(() => alive.clear());

  it("gives everything back", () => {
    const device = fakeDevice(floats);
    const textures = new HeatTextures(device as unknown as Device, frame);
    const field = new HeatField(frame);
    // The second fleet does not fit into the buffer of the first.
    for (const slots of [10, 1000]) {
      takeStep(field, slots);
      textures.add(field);
      textures.blur(WINDOW, 100, field, field.top(100));
    }
    expect(alive.size).toBeGreaterThan(0);
    textures.destroy();
    expect(alive.size).toBe(0);
  });

  it("makes nothing new from one step to the next", () => {
    const device = fakeDevice(floats);
    const textures = new HeatTextures(device as unknown as Device, frame);
    const field = new HeatField(frame);
    const step = () => {
      takeStep(field, 100);
      textures.add(field);
      textures.blur(WINDOW, 100, field, field.top(100));
    };
    step();
    const { size } = alive;
    const made = device.createTexture.mock.calls.length;
    for (let i = 0; i < 20; i++) step();
    expect(alive.size).toBe(size);
    expect(device.createTexture.mock.calls.length).toBe(made);
  });

  it("only asks for float textures where they can be drawn into", () => {
    const device = fakeDevice(floats);
    new HeatTextures(device as unknown as Device, frame);
    const formats = device.createTexture.mock.calls.map(
      ([props]) => (props as { format: string }).format
    );
    expect(formats.includes("r16float")).toBe(floats);
  });
});
