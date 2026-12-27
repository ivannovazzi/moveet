import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatTimeOfDay } from "@/lib/simulatedTime";
import TempoInline from "./TempoInline";

const show = (speedMultiplier: number, reached: number | null) =>
  render(
    <TempoInline
      clock={{
        currentTime: "2026-01-05T07:00:00.000Z",
        speedMultiplier,
        hour: 7,
        timeOfDay: "morning_rush",
      }}
      reached={reached}
      detailsOpen={false}
      onToggleDetails={vi.fn()}
    />
  );

describe("TempoInline", () => {
  it("shows the speed that is set while the simulator keeps up", () => {
    show(360, null);
    expect(screen.getByRole("button", { name: "Tempo 360×" })).toHaveTextContent(/360×$/);
  });

  it("shows the speed really reached, next to the one asked for", () => {
    show(3600, 87.4);
    const key = screen.getByRole("button", { name: "Tempo 3600×, running at 87×" });
    expect(key).toHaveTextContent("87×of 3600×");
  });

  it("tells the time in the simulated world", () => {
    show(1, null);
    const time = formatTimeOfDay(Date.parse("2026-01-05T07:00:00.000Z"));
    expect(screen.getByRole("button", { name: "Tempo 1×" })).toHaveTextContent(`${time}1×`);
  });

  it("keeps a decimal for a low speed", () => {
    show(10, 4.24);
    expect(screen.getByRole("button")).toHaveTextContent("4.2×");
  });
});
