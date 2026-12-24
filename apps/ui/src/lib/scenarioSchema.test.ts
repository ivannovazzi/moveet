import { describe, expect, it } from "vitest";
import {
  indexIssues,
  initialValue,
  kindOf,
  labelOf,
  setIn,
  switchVariant,
  variantsOf,
  type JsonSchema,
} from "./scenarioSchema";

const point: JsonSchema = {
  type: "object",
  properties: { lat: { type: "number" }, lng: { type: "number" } },
  required: ["lat", "lng"],
};

describe("kindOf", () => {
  it.each<[string, JsonSchema]>([
    ["number", { type: "integer" }],
    ["text", { type: "string" }],
    ["toggle", { type: "boolean" }],
    ["choice", { type: "string", enum: ["a"] }],
    ["choices", { type: "array", items: { type: "string", enum: ["a"] } }],
    ["words", { type: "array", items: { type: "string" } }],
    ["point", point],
    [
      "pair",
      { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], items: false },
    ],
    ["counts", { type: "object", additionalProperties: { type: "integer" } }],
    ["list", { type: "array", items: point }],
    ["group", { type: "object", properties: { a: { type: "number" } } }],
  ])("shows a %s", (kind, schema) => {
    expect(kindOf(schema)).toBe(kind);
  });
});

describe("initialValue", () => {
  it("holds the required parts, without making up numbers or places", () => {
    expect(
      initialValue({
        type: "object",
        properties: {
          type: { type: "string", const: "create_job" },
          pickup: point,
          count: { type: "integer" },
          strategy: { type: "string", enum: ["nearest", "manual"] },
          kind: { type: "string", enum: ["x", "y"] },
          target: { type: "object", properties: { all: { type: "boolean" } } },
          stops: { type: "array", items: point },
        },
        required: ["type", "pickup", "count", "kind", "target", "stops"],
      })
    ).toEqual({ type: "create_job", kind: "x", target: {}, stops: [] });
  });
});

describe("switchVariant", () => {
  const variants = variantsOf({
    oneOf: [
      {
        type: "object",
        properties: {
          type: { const: "dispatch" },
          vehicleId: { type: "string" },
          position: point,
          mode: { type: "string", enum: ["a"] },
        },
        required: ["type", "vehicleId"],
      },
      {
        type: "object",
        properties: {
          type: { const: "relocate" },
          vehicleId: { type: "string" },
          position: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }] },
          mode: { type: "string", enum: ["b"] },
        },
        required: ["type", "vehicleId", "mode"],
      },
    ],
  });

  it("keeps only the fields that mean the same in both", () => {
    expect([...variants.keys()]).toEqual(["dispatch", "relocate"]);
    expect(
      switchVariant(
        { type: "dispatch", vehicleId: "7", position: { lat: 1, lng: 2 }, mode: "a" },
        variants.get("dispatch"),
        variants.get("relocate")!
      )
    ).toEqual({ type: "relocate", vehicleId: "7", mode: "b" });
  });
});

describe("setIn", () => {
  const doc = { events: [{ at: 1, action: { type: "x", count: 2 } }], name: "n" };

  it("changes one place and leaves the rest alone", () => {
    const next = setIn(doc, ["events", 0, "action", "count"], 5);
    expect(next.events[0].action.count).toBe(5);
    expect(doc.events[0].action.count).toBe(2);
    expect(next.name).toBe("n");
  });

  it("removes a key set to undefined", () => {
    expect(setIn(doc, ["events", 0, "action", "count"], undefined).events[0].action).toEqual({
      type: "x",
    });
  });

  it("ignores a path whose event is gone", () => {
    expect(setIn(doc, ["events", 3, "action", "count"], 5)).toBe(doc);
    expect(setIn(doc, ["nothing", "here"], 5)).toBe(doc);
  });
});

it("labels fields with their unit", () => {
  expect(labelOf("minDurationMs")).toBe("Min duration (ms)");
  expect(labelOf("severity")).toBe("Severity");
  expect(labelOf("at")).toBe("Time (s)");
});

it("indexes issues by path and calls a missing value required", () => {
  const issues = indexIssues([
    { path: ["events", 0, "at"], message: "Invalid input: expected number, received undefined" },
    { path: ["events", 0, "at"], message: "second" },
    { path: ["name"], message: "name must be a non-empty string" },
  ]);
  expect([...issues]).toEqual([
    ["events.0.at", "Required"],
    ["name", "name must be a non-empty string"],
  ]);
});
