import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { controlsRef, setMapControlsRef } from "@/components/Map/providers/controls";
import { showOnMap } from "./mapFocus";

const original = controlsRef;

describe("showOnMap", () => {
  const focusOn = vi.fn();
  const setBounds = vi.fn();

  beforeEach(() => {
    setMapControlsRef({ ...original, getZoom: () => 12, focusOn, setBounds });
  });

  afterEach(() => {
    setMapControlsRef(original);
    vi.clearAllMocks();
  });

  it("flies to one place, given as [lat, lng], and close enough to read it", () => {
    showOnMap([-1.29, 36.82]);
    expect(focusOn).toHaveBeenCalledWith(36.82, -1.29, 15, expect.anything());
  });

  it("does not zoom out when the map is already closer", () => {
    setMapControlsRef({ ...original, getZoom: () => 17, focusOn, setBounds });
    showOnMap([-1.29, 36.82]);
    expect(focusOn).toHaveBeenCalledWith(36.82, -1.29, 17, expect.anything());
  });

  it("fits several places", () => {
    showOnMap([-1.31, 36.82], [-1.29, 36.8]);
    expect(setBounds).toHaveBeenCalledWith([
      [36.8, -1.31],
      [36.82, -1.29],
    ]);
  });

  it("treats places next to each other as one", () => {
    showOnMap([-1.29, 36.82], [-1.29001, 36.82001]);
    expect(setBounds).not.toHaveBeenCalled();
    expect(focusOn).toHaveBeenCalled();
  });

  it("does nothing without a place", () => {
    showOnMap();
    expect(focusOn).not.toHaveBeenCalled();
    expect(setBounds).not.toHaveBeenCalled();
  });
});
