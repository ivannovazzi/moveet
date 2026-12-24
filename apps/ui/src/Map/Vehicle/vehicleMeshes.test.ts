/**
 * Geometry invariants for the procedural vehicle meshes.
 *
 * These assert the things that are invisible until they are catastrophic: a
 * normal that points the wrong way only shows up once someone enables back-face
 * culling, and a stray index past the end of the position buffer is a GPU-side
 * crash with no useful stack.
 */
import { describe, it, expect } from "vitest";
import {
  VEHICLE_MESHES,
  MESH_VEHICLE_TYPES,
  MESH_REFERENCE_LENGTH_M,
  MATERIAL,
  meshTypeFor,
  FALLBACK_MESH_TYPE,
  type VehicleMesh,
} from "./vehicleMeshes";

/** The per-model budget: 3000 vehicles are then under a million triangles. */
const MAX_TRIANGLES = 300;

function vertexCount(mesh: VehicleMesh): number {
  return mesh.attributes.POSITION.value.length / 3;
}

function triangleCount(mesh: VehicleMesh): number {
  return mesh.indices.value.length / 3;
}

describe("vehicle meshes", () => {
  it("has a mesh for every type the simulator emits", () => {
    expect(MESH_VEHICLE_TYPES.sort()).toEqual(
      ["ambulance", "bus", "car", "motorcycle", "truck"].sort()
    );
  });

  it.each(MESH_VEHICLE_TYPES)("%s: attribute buffers agree on vertex count", (type) => {
    const mesh = VEHICLE_MESHES[type];
    const n = vertexCount(mesh);
    expect(n).toBeGreaterThan(0);
    expect(mesh.attributes.NORMAL.value.length).toBe(n * 3);
    expect(mesh.attributes.COLOR_0.value.length).toBe(n * 3);
  });

  it.each(MESH_VEHICLE_TYPES)("%s: every index is in range", (type) => {
    const mesh = VEHICLE_MESHES[type];
    const n = vertexCount(mesh);
    expect(mesh.indices.value.length % 3).toBe(0);
    for (const i of mesh.indices.value) {
      expect(i).toBeLessThan(n);
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: every normal is a unit vector", (type) => {
    const normals = VEHICLE_MESHES[type].attributes.NORMAL.value;
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      expect(len).toBeCloseTo(1, 5);
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: nothing sits below the ground plane", (type) => {
    const positions = VEHICLE_MESHES[type].attributes.POSITION.value;
    for (let i = 2; i < positions.length; i += 3) {
      expect(positions[i]).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: draws no downward-facing face", (type) => {
    // The bottom face is omitted on purpose: it is never visible from above and
    // at z=0 it would be coplanar with the road PathLayer and z-fight with it.
    const normals = VEHICLE_MESHES[type].attributes.NORMAL.value;
    for (let i = 0; i < normals.length; i += 3) {
      expect(normals[i + 2]).toBeGreaterThan(-0.99);
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: stays inside the triangle budget", (type) => {
    expect(triangleCount(VEHICLE_MESHES[type])).toBeLessThanOrEqual(MAX_TRIANGLES);
  });

  it("sizes the car to the documented reference length", () => {
    const positions = VEHICLE_MESHES.car.attributes.POSITION.value;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 1; i < positions.length; i += 3) {
      minY = Math.min(minY, positions[i]);
      maxY = Math.max(maxY, positions[i]);
    }
    expect(maxY - minY).toBeCloseTo(MESH_REFERENCE_LENGTH_M, 1);
  });

  it("points every model forward along +y", () => {
    // Yaw 0 must mean "heading north". A model that is longer across than along
    // would be drawn broadside to its direction of travel.
    for (const type of MESH_VEHICLE_TYPES) {
      const positions = VEHICLE_MESHES[type].attributes.POSITION.value;
      let spanX = 0;
      let spanY = 0;
      for (let i = 0; i < positions.length; i += 3) {
        spanX = Math.max(spanX, Math.abs(positions[i]));
        spanY = Math.max(spanY, Math.abs(positions[i + 1]));
      }
      expect(spanY).toBeGreaterThan(spanX);
    }
  });

  it("puts every kind of vehicle next to the others at its own size", () => {
    const { car, truck, bus, motorcycle, ambulance } = VEHICLE_MESHES;
    const byLength = [motorcycle, car, ambulance, truck, bus].map((mesh) => mesh.length);
    expect(byLength).toEqual([...byLength].sort((x, y) => x - y));
    expect(motorcycle.length).toBeCloseTo(2.1, 0);
    expect(bus.length).toBeCloseTo(12, 0);
    for (const { width, height } of [car, truck, bus, ambulance]) {
      expect(width).toBeGreaterThan(1.6);
      expect(width).toBeLessThan(2.8);
      expect(height).toBeGreaterThan(1.3);
      expect(height).toBeLessThan(3.8);
    }
  });

  it.each(MESH_VEHICLE_TYPES)("%s: has lamps at both ends", (type) => {
    const { POSITION, TEXCOORD_0 } = VEHICLE_MESHES[type].attributes;
    const endsOf = (material: number) => {
      const ys: number[] = [];
      for (let v = 0; v < TEXCOORD_0.value.length / 2; v++) {
        const at = [TEXCOORD_0.value[v * 2], TEXCOORD_0.value[v * 2 + 1]];
        if (at.includes(material)) ys.push(POSITION.value[v * 3 + 1]);
      }
      return ys;
    };
    expect(Math.min(...endsOf(MATERIAL.headlamp))).toBeGreaterThan(0);
    expect(Math.max(...endsOf(MATERIAL.taillamp))).toBeLessThan(0);
  });

  describe("meshTypeFor", () => {
    it.each(MESH_VEHICLE_TYPES)("passes %s through", (type) => {
      expect(meshTypeFor(type)).toBe(type);
    });

    it("falls back for an unknown type", () => {
      expect(meshTypeFor("hovercraft")).toBe(FALLBACK_MESH_TYPE);
    });

    it("falls back for a missing type", () => {
      expect(meshTypeFor(undefined)).toBe(FALLBACK_MESH_TYPE);
    });
  });
});
