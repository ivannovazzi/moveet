import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import Inspector from "./Inspector";
import { createVehicle } from "@/test/mocks/types";
import { vehicleEventStore } from "./vehicleEventStore";
import type { JobDTO } from "@/types";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";

beforeEach(() => vehicleEventStore.clear());

function job(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    id: "job-1",
    reference: "JOB-4F2A",
    status: "transporting",
    pickup: { position: [-1.29, 36.82] },
    dropoff: { position: [-1.3, 36.84] },
    strategy: "nearest",
    vehicleId: "v1",
    vehicleName: "Unit 1",
    createdAt: 0,
    slaSeconds: 900,
    slaDeadline: 900_000,
    slaBreached: false,
    ...overrides,
  };
}

describe("Inspector job field", () => {
  it("names the job a vehicle is carrying", () => {
    render(<Inspector vehicle={createVehicle({ id: "v1" })} job={job()} onClose={vi.fn()} />);

    expect(screen.getByText("JOB-4F2A")).toBeInTheDocument();
  });

  it("flags a job past its SLA", () => {
    render(
      <Inspector
        vehicle={createVehicle({ id: "v1" })}
        job={job({ slaBreached: true })}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("Late")).toBeInTheDocument();
  });

  it("omits the field for a free vehicle", () => {
    render(<Inspector vehicle={createVehicle({ id: "v1" })} onClose={vi.fn()} />);

    expect(screen.queryByText("Job")).not.toBeInTheDocument();
  });
});

describe("Inspector device section", () => {
  /** A run that began at 07:00 in the simulated world, at two in the morning outside it. */
  const TIMELINE = new Date(2026, 0, 1, 2, 0, 0).getTime();
  const at = (minutes: number) => TIMELINE + minutes * 60_000;
  beforeEach(() =>
    anchorSimulatedTime(
      {
        currentTime: new Date(2026, 0, 1, 7, 0, 0).toISOString(),
        speedMultiplier: 1,
        hour: 7,
        timeOfDay: "morning_rush",
        timeline: TIMELINE,
      },
      false
    )
  );
  afterEach(resetSimulatedTime);

  it("renders nothing for a device with no fault profile", () => {
    render(<Inspector vehicle={createVehicle({ id: "v1" })} onClose={vi.fn()} />);

    expect(screen.queryByText("Device")).not.toBeInTheDocument();
  });

  it("says a profiled device is reporting clean", () => {
    render(
      <Inspector vehicle={createVehicle({ id: "v1", faults: { active: [] } })} onClose={vi.fn()} />
    );

    expect(screen.getByText("Device")).toBeInTheDocument();
    expect(screen.getByText("Reporting clean")).toBeInTheDocument();
  });

  it("names each fault shaping the current sample", () => {
    render(
      <Inspector
        vehicle={createVehicle({ id: "v1", faults: { active: ["frozen_gps", "duplicate"] } })}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("frozen")).toBeInTheDocument();
    expect(screen.getByText("duplicate")).toBeInTheDocument();
    expect(screen.queryByText("Reporting clean")).not.toBeInTheDocument();
  });

  it("dates the last report of an offline vehicle instead of calling it idle", () => {
    const vehicle = createVehicle({
      id: "v1",
      speed: 0,
      timestamp: at(1.5),
      faults: { active: ["signal_loss"], reportedAt: at(15) },
    });
    render(<Inspector vehicle={vehicle} onClose={vi.fn()} />);

    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(screen.queryByText("0 km/h")).not.toBeInTheDocument();
    expect(screen.getByText("Last report").parentElement).toHaveTextContent("07:15:00");
    expect(screen.queryByText("Device time")).not.toBeInTheDocument();
  });

  it("shows the remaining battery when the profile models one", () => {
    render(
      <Inspector
        vehicle={createVehicle({ id: "v1", faults: { active: [], battery: 37.4 } })}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("37%")).toBeInTheDocument();
  });

  it("shows a signed clock skew and the device's own clock", () => {
    render(
      <Inspector
        vehicle={createVehicle({
          id: "v1",
          faults: { active: ["clock_skew"], skewMs: -45_000, reportedAt: at(15) },
          timestamp: at(1.5) - 45_000,
        })}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText("−45 s")).toBeInTheDocument();
    expect(screen.getByText("Clock skew")).toBeInTheDocument();
    // The device's wrong clock, as it would read in the simulated world.
    expect(screen.getByText("Device time").parentElement).toHaveTextContent("07:14:15");
  });

  it("gives no time for a sample that says none, as in an old recording", () => {
    const vehicle = (active: ("signal_loss" | "frozen_gps")[]) =>
      createVehicle({ id: "v1", timestamp: at(1.5), faults: { active } });
    const { rerender } = render(<Inspector vehicle={vehicle(["signal_loss"])} onClose={vi.fn()} />);
    expect(screen.queryByText("Last report")).not.toBeInTheDocument();
    rerender(<Inspector vehicle={vehicle(["frozen_gps"])} onClose={vi.fn()} />);
    expect(screen.queryByText("Device time")).not.toBeInTheDocument();
  });

  it("omits a zero skew rather than reporting 0s", () => {
    render(
      <Inspector
        vehicle={createVehicle({ id: "v1", faults: { active: [], skewMs: 0 } })}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText("Clock skew")).not.toBeInTheDocument();
  });
});
