import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OptionsContext } from "@/data/context";
import type { StartOptions } from "@/types";
import AdvancedTuningTab from "./AdvancedTuningTab";

vi.mock("@/utils/client", () => ({
  default: { getOptions: () => Promise.resolve({}), onOptions: vi.fn(), updateOptions: vi.fn() },
}));

const OPTIONS: StartOptions = {
  minSpeed: 20,
  maxSpeed: 60,
  speedVariation: 0.1,
  acceleration: 5,
  deceleration: 7,
  turnThreshold: 30,
  heatZoneSpeedFactor: 0.5,
  updateInterval: 500,
  adapterSyncInterval: 1000,
};

describe("AdvancedTuningTab", () => {
  it("gives every value its unit and says what it does", () => {
    render(
      <OptionsContext.Provider value={{ options: OPTIONS, setOptions: vi.fn() }}>
        <AdvancedTuningTab maxSpeedRef={{ current: 0 }} />
      </OptionsContext.Provider>
    );
    for (const value of ["10%", "50%", "30°", "500 ms", "1000 ms"]) {
      expect(screen.getByText(value)).toBeInTheDocument();
    }
    for (const slider of screen.getAllByRole("slider")) {
      expect(slider).toHaveAccessibleDescription();
    }
  });

  it("leaves out what the vehicle type decides, and says so", () => {
    render(
      <OptionsContext.Provider value={{ options: OPTIONS, setOptions: vi.fn() }}>
        <AdvancedTuningTab maxSpeedRef={{ current: 0 }} />
      </OptionsContext.Provider>
    );
    expect(screen.queryByText("Acceleration")).not.toBeInTheDocument();
    expect(screen.getByText(/Top speed and acceleration come with the type/)).toBeInTheDocument();
  });
});
