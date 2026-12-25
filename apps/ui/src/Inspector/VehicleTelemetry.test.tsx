import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import VehicleTelemetry from "./VehicleTelemetry";
import { TELEMETRY_CAPACITY, TELEMETRY_SAMPLE_MS } from "./telemetry";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import { vehicleStore } from "@/hooks/vehicleStore";
import { createVehicleDTO } from "@/test/mocks/types";

function renderTelemetry() {
  return render(<VehicleTelemetry vehicleId="v1" />);
}

beforeEach(() => {
  vi.useFakeTimers();
  vehicleStore.replace([createVehicleDTO({ id: "v1", speed: 40 })]);
});
afterEach(() => {
  vi.useRealTimers();
  resetSimulatedTime();
  vehicleStore.replace([]);
});

describe("VehicleTelemetry", () => {
  it("shows a collecting state until there are two samples", () => {
    renderTelemetry();
    expect(screen.getByText("Collecting telemetry…")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Speed/ })).not.toBeInTheDocument();
  });

  it("says how far back the series goes, in simulated time", () => {
    const clock = {
      currentTime: new Date(Date.now()).toISOString(),
      speedMultiplier: 10,
      hour: 7,
      timeOfDay: "morning_rush" as const,
      timeline: Date.now(),
    };
    anchorSimulatedTime(clock, true);
    renderTelemetry();
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS * TELEMETRY_CAPACITY));
    expect(screen.getByText("Last 10 min")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Speed, last 10 min" })).toBeInTheDocument();
  });

  it("adds nothing while the simulation is stopped", () => {
    renderTelemetry();
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS * 2));
    anchorSimulatedTime(
      {
        currentTime: new Date().toISOString(),
        speedMultiplier: 1,
        hour: 7,
        timeOfDay: "morning_rush",
        timeline: Date.now(),
      },
      false
    );
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS * 30));
    expect(screen.getByText("Last 3 s")).toBeInTheDocument();
  });

  it("draws the speed spark once a series exists", () => {
    renderTelemetry();
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS));
    expect(screen.getByRole("img", { name: "Speed, last 2 s" })).toBeInTheDocument();
    expect(screen.getByText("40 km/h")).toBeInTheDocument();
  });

  it("draws the ETA spark and readout from the simulator's own ETA", () => {
    vehicleStore.replace([createVehicleDTO({ id: "v1", speed: 40, etaSeconds: 45 })]);
    renderTelemetry();
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS));
    expect(screen.getByRole("img", { name: /Remaining time to destination/ })).toBeInTheDocument();
    expect(screen.getByText("45 s")).toBeInTheDocument();
  });

  it("does not go on drawing the last report of an offline device", () => {
    renderTelemetry();
    vehicleStore.replace([
      createVehicleDTO({ id: "v1", speed: 40, faults: { active: ["signal_loss"] } }),
    ]);
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS));
    expect(screen.queryByText("40 km/h")).not.toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("leaves the ETA blank rather than inventing one for an unrouted vehicle", () => {
    renderTelemetry();
    act(() => vi.advanceTimersByTime(TELEMETRY_SAMPLE_MS));
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: /Remaining time to destination/ })
    ).not.toBeInTheDocument();
  });
});
