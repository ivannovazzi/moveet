import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { TimeOfDay } from "@/types";
import TempoPanel from "./TempoPanel";

function at(hour: number, timeOfDay: TimeOfDay) {
  const { unmount } = render(
    <TempoPanel
      clock={{
        // Local time, like the readout beside the label.
        currentTime: new Date(2026, 0, 5, hour, 2).toISOString(),
        speedMultiplier: 1,
        hour,
        timeOfDay,
      }}
      onSetMultiplier={vi.fn()}
    />
  );
  const text = document.body.textContent ?? "";
  unmount();
  return text;
}

describe("TempoPanel's part of the day", () => {
  it.each<[number, TimeOfDay, string]>([
    [6, "midday", "Early morning"],
    [8, "morning_rush", "Morning rush"],
    [10, "midday", "Morning"],
    [12, "midday", "Midday"],
    [15, "midday", "Afternoon"],
    [18, "evening_rush", "Evening rush"],
    [19, "midday", "Evening"],
    [23, "night", "Night"],
  ])("at %i:02 (%s for traffic) reads %s", (hour, timeOfDay, label) => {
    expect(at(hour, timeOfDay)).toContain(label);
    if (label !== "Midday") expect(screen.queryByText("Midday")).not.toBeInTheDocument();
  });
});
