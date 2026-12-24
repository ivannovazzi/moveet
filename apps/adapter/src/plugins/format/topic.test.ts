import { describe, expect, it } from "vitest";
import { encodeTopicValue, parseTopicTemplate, validateTopicName } from "./topic";

const context = {
  id: "v1",
  type: "car",
  metadata: { fleetId: "north", nested: { zone: 3 }, list: [1] },
};

describe("parseTopicTemplate", () => {
  it("fills placeholders from the message context, including dot-paths", () => {
    const topic = parseTopicTemplate(
      "fleet/{fleetId}/{metadata.nested.zone}/vehicle/{id}/position"
    );
    expect(topic.render(context)).toBe("fleet/north/3/vehicle/v1/position");
  });

  it("uses the fallback when a value is missing or empty", () => {
    const topic = parseTopicTemplate("fleet/{fleetId|unassigned}/{id}");
    expect(topic.render({ id: "v1" })).toBe("fleet/unassigned/v1");
    expect(topic.render({ id: "v1", metadata: { fleetId: "" } })).toBe("fleet/unassigned/v1");
  });

  it("fails for a message with no value and no fallback", () => {
    const topic = parseTopicTemplate("fleet/{fleetId}/{id}");
    expect(() => topic.render({ id: "v1" })).toThrow(/\{fleetId\} has no value/);
    expect(() => topic.render({ id: "v1", metadata: { fleetId: { a: 1 } } })).toThrow(/no value/);
  });

  it.each([
    ["a/b", "a%2Fb"],
    ["+", "%2B"],
    ["#", "%23"],
    ["$SYS", "%24SYS"],
    ["100%", "100%25"],
    ["a\u0000b", "a%00b"],
    ["line\nbreak", "line%0Abreak"],
    ["\ud800", "\ufffd"],
    ["\uffff", "%EF%BF%BF"],
    ["KBZ 123é", "KBZ 123é"],
  ])("encodes %j so it stays inside one topic level", (raw, encoded) => {
    expect(encodeTopicValue(raw)).toBe(encoded);
    expect(parseTopicTemplate("v/{id}/p").render({ id: raw })).toBe(`v/${encoded}/p`);
  });

  it("never maps two different ids to one topic", () => {
    const topic = parseTopicTemplate("v/{id}");
    expect(topic.render({ id: "a/b" })).not.toBe(topic.render({ id: "a%2Fb" }));
  });

  it("rejects a rendered topic longer than MQTT allows", () => {
    expect(() => parseTopicTemplate("v/{id}").render({ id: "x".repeat(65_536) })).toThrow(/65535/);
  });

  it.each([
    ["", /empty/],
    ["fleet/+/{id}", /wildcard/],
    ["fleet/{id}/#", /wildcard/],
    ["$SYS/{id}", /start with/],
    ["fleet/{id", /brace/],
    ["fleet/id}", /brace/],
    ["fleet/{}", /placeholder/],
    ["fleet/{id|}", /placeholder/],
    ["fleet/{__proto__.x}", /placeholder/],
    ["fleet/{a b}", /placeholder/],
    ["fleet/\u0000/{id}", /control/],
  ])("rejects the template %j", (template, message) => {
    expect(() => parseTopicTemplate(template)).toThrow(message);
  });
});

describe("validateTopicName", () => {
  it("accepts a literal topic and rejects placeholders", () => {
    expect(() => validateTopicName("moveet/adapter/availability")).not.toThrow();
    expect(() => validateTopicName("moveet/{id}")).toThrow(/brace/);
  });
});
