import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_EYES, difference, fromBytes, readToken } from "@/test/color";
import { GEOFENCE_COLORS, geofenceColor } from "./geofenceColors";

const css = readFileSync(`${import.meta.dirname}/../../styles/tokens.css`, "utf8");
const TRAFFIC = ["free", "slow", "heavy", "jam", "closed"];
const bytes = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

describe("the colours geofences start with", () => {
  it.each(Object.entries(GEOFENCE_COLORS))("%s is none of the traffic colours", (_type, hex) => {
    for (const level of TRAFFIC) {
      for (const eyes of ALL_EYES) {
        const traffic = readToken(css, `--color-traffic-${level}`);
        expect(difference(fromBytes(bytes(hex)), traffic, eyes), level).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it("gives way to a colour of the fence's own", () => {
    expect(geofenceColor({ type: "restricted", color: "#aa00ff" })).toBe("#aa00ff");
    expect(geofenceColor({ type: "restricted" })).toBe(GEOFENCE_COLORS.restricted);
  });
});
