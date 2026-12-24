import { describe, expect, it } from "vitest";
import { plainError } from "./plainError";

describe("plainError", () => {
  it("replaces what browsers say about a failed connection", () => {
    const browsers = [
      "Failed to fetch",
      "NetworkError when attempting to fetch resource.",
      "Load failed",
    ];
    for (const message of browsers) {
      expect(plainError(message)).toBe("The simulator does not answer.");
    }
  });

  it("keeps what the simulator itself said", () => {
    expect(plainError("Position is outside the road network")).toBe(
      "Position is outside the road network"
    );
  });
});
