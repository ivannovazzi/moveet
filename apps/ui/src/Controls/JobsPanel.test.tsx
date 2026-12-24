import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import JobsPanel, { type JobsPanelProps } from "./JobsPanel";
import type { JobDTO, JobStatus } from "@/types";
import { NO_JOB_DETAILS, type JobDraft } from "@/hooks/useJobDraft";
import { RoadsContext } from "@/data/context";
import { controlsRef, setMapControlsRef } from "@/components/Map/providers/controls";

const { getDispatch } = vi.hoisted(() => ({ getDispatch: vi.fn() }));
vi.mock("@/utils/client", () => ({
  default: { getDispatch, onConnectionStateChange: () => () => {} },
}));

const NOW = 1_700_000_000_000;

function createJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    id: "job-1",
    reference: "JOB-0001",
    status: "en_route" as JobStatus,
    pickup: { position: [-1.29, 36.82] },
    dropoff: { position: [-1.31, 36.85] },
    strategy: "nearest",
    vehicleId: "v1",
    vehicleName: "Unit 1",
    createdAt: NOW,
    slaSeconds: 900,
    slaDeadline: NOW + 900_000,
    slaBreached: false,
    ...overrides,
  };
}

function createDraft(overrides: Partial<JobDraft> = {}): JobDraft {
  return {
    stage: "idle",
    active: false,
    pickup: null,
    strategy: "nearest",
    slaMinutes: 15,
    details: NO_JOB_DETAILS,
    submitting: false,
    setStrategy: vi.fn(),
    setSlaMinutes: vi.fn(),
    setDetails: vi.fn(),
    start: vi.fn(),
    cancel: vi.fn(),
    handleMapClick: vi.fn(),
    ...overrides,
  };
}

function renderPanel(overrides: Partial<JobsPanelProps> = {}) {
  const jobs = overrides.jobs ?? [];
  const props: JobsPanelProps = {
    jobs,
    counts: overrides.counts ?? {
      total: jobs.length,
      live: jobs.length,
      queued: 0,
      breached: 0,
    },
    draft: overrides.draft ?? createDraft(),
    onCancelJob: overrides.onCancelJob ?? vi.fn().mockResolvedValue(undefined),
    onDeleteJob: overrides.onDeleteJob ?? vi.fn().mockResolvedValue(undefined),
    error: overrides.error,
  };
  render(<JobsPanel {...props} />);
  return props;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  getDispatch.mockResolvedValue({ data: { external: null } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("JobsPanel", () => {
  it("shows an empty state before any job exists", () => {
    renderPanel();

    expect(screen.getByText(/No jobs yet/i)).toBeInTheDocument();
  });

  it("renders an error state when the board failed to load", () => {
    renderPanel({ error: "connection lost" });

    expect(screen.getByText("connection lost")).toBeInTheDocument();
  });

  it("lists a job by reference with an operator-facing status", () => {
    renderPanel({ jobs: [createJob({ status: "transporting" })] });

    expect(screen.getByText("JOB-0001")).toBeInTheDocument();
    expect(screen.getByText("Carrying")).toBeInTheDocument();
  });

  it.each<[JobStatus, string]>([
    ["pending", "Queued"],
    ["assigned", "Assigned"],
    ["en_route", "To pickup"],
    ["on_scene", "On scene"],
    ["transporting", "Carrying"],
    ["complete", "Complete"],
    ["cancelled", "Cancelled"],
    ["failed", "Failed"],
  ])("labels the %s status as %s", (status, label) => {
    renderPanel({ jobs: [createJob({ status })] });

    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("shows the assigned unit and pickup ETA while inbound", () => {
    renderPanel({ jobs: [createJob({ status: "en_route", etaToPickupSeconds: 180 })] });

    expect(screen.getByText("Unit 1 · pickup in 3 min")).toBeInTheDocument();
  });

  it("switches to the dropoff ETA once carrying", () => {
    renderPanel({ jobs: [createJob({ status: "transporting", etaToDropoffSeconds: 45 })] });

    expect(screen.getByText("Unit 1 · dropoff in 45 s")).toBeInTheDocument();
  });

  it("explains why a queued job has no vehicle", () => {
    renderPanel({
      jobs: [
        createJob({
          status: "pending",
          vehicleId: undefined,
          vehicleName: undefined,
          error: "Waiting for an available vehicle",
        }),
      ],
    });

    expect(screen.getByText("Waiting for an available vehicle")).toBeInTheDocument();
  });

  describe("load, windows and stops", () => {
    const details = () => screen.queryByTestId("job-details")?.textContent;
    const stop = (over: Partial<JobDTO["pickup"]>) => ({
      position: [-1.29, 36.82] as [number, number],
      ...over,
    });

    it("adds nothing to a plain job", () => {
      renderPanel({
        jobs: [
          createJob({ demand: 1, pickup: stop({ sequence: 1 }), dropoff: stop({ sequence: 2 }) }),
        ],
      });
      expect(details()).toBeUndefined();
    });

    it("shows the load, the place of both stops in a shared round and their windows", () => {
      renderPanel({
        jobs: [
          createJob({
            demand: 3,
            pickup: stop({
              sequence: 2,
              window: { start: NOW + 60_000, end: NOW + 300_000 },
            }),
            dropoff: stop({ sequence: 5, window: { end: NOW - 30_000 } }),
          }),
        ],
      });
      expect(details()).toBe(
        "Load 3 · Pickup stop 2, opens in 1:00, closes 5:00 · Dropoff stop 5, closes +0:30"
      );
    });

    it("says how late a stop was served", () => {
      renderPanel({
        jobs: [
          createJob({
            status: "complete",
            pickup: stop({ arrivedAt: NOW, lateSeconds: 0, window: { end: NOW } }),
            dropoff: stop({ arrivedAt: NOW, lateSeconds: 90, sequence: 1 }),
          }),
        ],
      });
      expect(details()).toBe("Dropoff 2 min late");
    });

    it("offers the insertion strategy", async () => {
      const draft = createDraft();
      renderPanel({ draft });
      fireEvent.click(screen.getByRole("button", { name: "Insertion" }));
      expect(draft.setStrategy).toHaveBeenCalledWith("insertion");
    });
  });

  it("counts down to the SLA deadline for a live job", () => {
    renderPanel({ jobs: [createJob({ slaDeadline: NOW + 125_000 })] });

    expect(screen.getByText("2:05")).toBeInTheDocument();
  });

  it("marks time past the deadline with a leading +", () => {
    renderPanel({
      jobs: [createJob({ slaDeadline: NOW - 65_000, slaBreached: true })],
    });

    expect(screen.getByText("+1:05")).toBeInTheDocument();
    expect(screen.getByText("Late")).toBeInTheDocument();
  });

  it("hides the countdown for a finished job", () => {
    renderPanel({
      jobs: [createJob({ status: "complete", slaDeadline: NOW + 125_000 })],
      counts: { total: 1, live: 0, queued: 0, breached: 0 },
    });

    expect(screen.queryByText("2:05")).not.toBeInTheDocument();
  });

  it("offers cancel for a live job and calls it with the job id", async () => {
    const user = userEvent.setup();
    const props = renderPanel({ jobs: [createJob()] });

    await user.click(screen.getByRole("button", { name: "Cancel job JOB-0001" }));

    expect(props.onCancelJob).toHaveBeenCalledWith("job-1");
  });

  it("offers removal instead of cancel once a job is finished", async () => {
    const user = userEvent.setup();
    const props = renderPanel({
      jobs: [createJob({ status: "complete" })],
      counts: { total: 1, live: 0, queued: 0, breached: 0 },
    });

    expect(screen.queryByRole("button", { name: /^Cancel job/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove job JOB-0001" }));

    expect(props.onDeleteJob).toHaveBeenCalledWith("job-1");
  });

  it("starts a placement from the New job button", async () => {
    const user = userEvent.setup();
    const draft = createDraft();
    renderPanel({ draft });

    await user.click(screen.getByRole("button", { name: "New job" }));

    expect(draft.start).toHaveBeenCalled();
  });

  it("tells the operator which click is next while placing", () => {
    renderPanel({ draft: createDraft({ stage: "pickup", active: true }) });

    expect(screen.getByRole("status")).toHaveTextContent("Click the map to set the pickup.");
  });

  it("asks for the dropoff once the pickup is down", () => {
    renderPanel({
      draft: createDraft({ stage: "dropoff", active: true, pickup: [-1.29, 36.82] }),
    });

    expect(screen.getByRole("status")).toHaveTextContent("Click the map to set the dropoff.");
  });

  it("swaps New job for Cancel while a placement is in flight", async () => {
    const user = userEvent.setup();
    const draft = createDraft({ stage: "pickup", active: true });
    renderPanel({ draft });

    expect(screen.queryByRole("button", { name: "New job" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(draft.cancel).toHaveBeenCalled();
  });

  it("selects the assignment strategy", async () => {
    const user = userEvent.setup();
    const draft = createDraft();
    renderPanel({ draft });

    await user.click(screen.getByRole("button", { name: "Best ETA" }));

    expect(draft.setStrategy).toHaveBeenCalledWith("best_eta");
  });

  it("marks the active strategy as pressed", () => {
    renderPanel({ draft: createDraft({ strategy: "best_eta" }) });

    expect(screen.getByRole("button", { name: "Best ETA" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "Nearest" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("edits the SLA budget in minutes", () => {
    const draft = createDraft();
    renderPanel({ draft });

    // fireEvent (not user.type) because the field is controlled by the draft:
    // a mocked setter never moves `value`, so typed keystrokes would append.
    fireEvent.change(screen.getByLabelText("SLA budget in minutes"), {
      target: { value: "7" },
    });

    expect(draft.setSlaMinutes).toHaveBeenLastCalledWith(7);
  });

  it("ignores an emptied SLA field instead of committing zero", () => {
    const draft = createDraft();
    renderPanel({ draft });

    fireEvent.change(screen.getByLabelText("SLA budget in minutes"), {
      target: { value: "" },
    });

    expect(draft.setSlaMinutes).not.toHaveBeenCalled();
  });

  it("lists the newest job first", () => {
    renderPanel({
      jobs: [
        createJob({ id: "old", reference: "JOB-OLD", createdAt: NOW - 60_000 }),
        createJob({ id: "new", reference: "JOB-NEW", createdAt: NOW }),
      ],
    });

    const references = screen.getAllByText(/^JOB-(OLD|NEW)$/).map((el) => el.textContent);
    expect(references).toEqual(["JOB-NEW", "JOB-OLD"]);
  });

  describe("more options", () => {
    const more = () => screen.getByRole("button", { name: /^More/ });

    it("keeps the extra fields out of the way until asked for", () => {
      renderPanel();
      expect(more()).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByLabelText("Load")).not.toBeInTheDocument();
      fireEvent.click(more());
      expect(screen.getByLabelText("Load")).toBeInTheDocument();
    });

    it("sets load, windows and service times", () => {
      const draft = createDraft();
      renderPanel({ draft });
      fireEvent.click(more());
      const set = (label: string, value: string) =>
        fireEvent.change(screen.getByLabelText(label), { target: { value } });

      set("Load", "3");
      expect(draft.setDetails).toHaveBeenLastCalledWith({ ...NO_JOB_DETAILS, demand: 3 });
      set("Pickup opens after, in minutes", "5");
      expect(draft.setDetails).toHaveBeenLastCalledWith({
        ...NO_JOB_DETAILS,
        pickup: { opensAfter: 5 },
      });
      set("Dropoff closes after, in minutes", "40");
      expect(draft.setDetails).toHaveBeenLastCalledWith({
        ...NO_JOB_DETAILS,
        dropoff: { closesAfter: 40 },
      });
      set("Service time at the dropoff, in minutes", "2");
      expect(draft.setDetails).toHaveBeenLastCalledWith({
        ...NO_JOB_DETAILS,
        dropoff: { serviceMinutes: 2 },
      });
    });

    it("says what is set while folded away, and clears it", () => {
      const draft = createDraft({
        details: {
          demand: 3,
          pickup: { opensAfter: 5, closesAfter: 15 },
          dropoff: { serviceMinutes: 2 },
        },
      });
      renderPanel({ draft });
      expect(
        screen.getByText("Load 3 · pickup from 5 to 15 min · dropoff takes 2 min")
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      expect(draft.setDetails).toHaveBeenCalledWith(NO_JOB_DETAILS);
    });

    it("does not start a job whose window ends before it starts", () => {
      renderPanel({
        draft: createDraft({
          details: { demand: 1, pickup: { opensAfter: 20, closesAfter: 10 }, dropoff: {} },
        }),
      });
      expect(screen.getByText("The pickup closes before it opens.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "New job" })).toBeDisabled();
    });
  });

  describe("the external dispatcher", () => {
    it("is not offered without one", async () => {
      renderPanel();
      await act(async () => {});
      expect(getDispatch).toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "External" })).not.toBeInTheDocument();
    });

    it("is offered when the simulator has one", async () => {
      getDispatch.mockResolvedValue({ data: { external: { fallback: "nearest" } } });
      const draft = createDraft();
      renderPanel({ draft });
      fireEvent.click(await screen.findByRole("button", { name: "External" }));
      expect(draft.setStrategy).toHaveBeenCalledWith("external");
    });

    it("falls back to the default strategy when it is gone", async () => {
      const draft = createDraft({ strategy: "external" });
      renderPanel({ draft });
      await vi.waitFor(() => expect(draft.setStrategy).toHaveBeenCalledWith("nearest"));
    });
  });

  describe("active and done", () => {
    const board = () => [
      createJob({ id: "a", reference: "JOB-LIVE" }),
      createJob({ id: "b", reference: "JOB-WAIT", status: "pending" }),
      createJob({ id: "c", reference: "JOB-DONE", status: "complete", completedAt: NOW }),
      createJob({ id: "d", reference: "JOB-GONE", status: "cancelled" }),
    ];
    const shown = () => screen.queryAllByText(/^JOB-/).map((el) => el.textContent);

    it("shows the jobs being worked on, and the finished ones apart", () => {
      renderPanel({ jobs: board() });
      expect(shown().sort()).toEqual(["JOB-LIVE", "JOB-WAIT"]);
      fireEvent.click(screen.getByRole("tab", { name: /Done/ }));
      expect(shown().sort()).toEqual(["JOB-DONE", "JOB-GONE"]);
    });

    it("counts both", () => {
      renderPanel({ jobs: board() });
      expect(screen.getByRole("tab", { name: /Active/ })).toHaveTextContent("2");
      expect(screen.getByRole("tab", { name: /Done/ })).toHaveTextContent("2");
    });

    it("says when nothing is active any more", () => {
      renderPanel({ jobs: board().slice(2) });
      fireEvent.click(screen.getByRole("tab", { name: /Active/ }));
      expect(screen.getByText("No active jobs.")).toBeInTheDocument();
    });
  });

  it("says where a job goes in street names, not coordinates", () => {
    const props = {
      jobs: [
        createJob({
          pickup: { position: [-1.29, 36.81] },
          dropoff: { position: [-1.28, 36.81], label: "Ward B" },
        }),
      ],
    };
    const street = (lat: number): [number, number][] => [
      [36.8, lat],
      [36.82, lat],
    ];
    render(
      <RoadsContext.Provider
        value={{
          roads: [{ name: "First Avenue", nodeIds: new Set(), streets: [street(-1.29)] }],
          setRoads: vi.fn(),
        }}
      >
        <JobsPanel
          {...props}
          counts={{ total: 1, live: 1, queued: 0, breached: 0 }}
          draft={createDraft()}
          onCancelJob={vi.fn()}
          onDeleteJob={vi.fn()}
          onAssignJob={vi.fn()}
          vehicles={[]}
          jobByVehicleId={new Map()}
        />
      </RoadsContext.Provider>
    );
    expect(screen.getByText("First Avenue to Ward B")).toBeInTheDocument();
  });

  it("shows a job on the map when its row is clicked", () => {
    const original = controlsRef;
    const setBounds = vi.fn();
    setMapControlsRef({ ...original, setBounds });
    renderPanel({ jobs: [createJob()] });
    fireEvent.click(screen.getByRole("button", { name: "Show JOB-0001 on the map" }));
    expect(setBounds).toHaveBeenCalledWith([
      [36.82, -1.31],
      [36.85, -1.29],
    ]);
    setMapControlsRef(original);
  });

  it("counts an ETA down from the assignment it was given at", () => {
    renderPanel({
      jobs: [createJob({ assignedAt: NOW - 120_000, etaToPickupSeconds: 300 })],
    });
    expect(screen.getByText("Unit 1 · pickup in 3 min")).toBeInTheDocument();
  });

  it("does not count below zero", () => {
    renderPanel({
      jobs: [createJob({ assignedAt: NOW - 400_000, etaToPickupSeconds: 300 })],
    });
    expect(screen.getByText("Unit 1 · pickup due")).toBeInTheDocument();
  });
});
