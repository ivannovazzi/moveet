import { describe, expect, it } from "vitest";
import { simulationLed } from "./simulationLed";

const text = (...args: Parameters<typeof simulationLed>) => {
  const { text, title, tone } = simulationLed(...args);
  return [text, title, tone];
};

describe("simulationLed", () => {
  it("reads the simulation while it is what the map shows", () => {
    expect(text(true, true, { mode: "live" })).toEqual(["Running", "Simulation running", "ok"]);
    expect(text(true, false, { mode: "live" })).toEqual(["Paused", "Simulation paused", "idle"]);
  });

  it("reads the replay while one plays, not the simulation standing still behind it", () => {
    expect(text(true, false, { mode: "replay" })).toEqual(["Replay", "Replay playing", "ok"]);
    expect(text(true, false, { mode: "replay", paused: true })).toEqual([
      "Replay paused",
      "Replay paused",
      "idle",
    ]);
  });

  it("claims nothing without a connection", () => {
    expect(text(false, true, { mode: "replay" })).toEqual([
      undefined,
      "Simulation state unknown",
      "idle",
    ]);
  });
});
