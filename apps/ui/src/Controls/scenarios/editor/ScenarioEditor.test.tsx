import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JsonSchema } from "@/lib/scenarioSchema";
import type { ScenarioDocument } from "@/types";
import ScenarioEditor from "./ScenarioEditor";
import type { PickControl } from "./SchemaForm";
import { assignLanes } from "./Timeline";
import { discardDraft, getDraftState, isDirty, openDraft, useDraft } from "./draftStore";

const getScenarioSchema = vi.fn();
const validateScenario = vi.fn();
const saveScenarioFile = vi.fn();
vi.mock("@/utils/client", () => ({
  default: {
    getScenarioSchema: (...a: unknown[]) => getScenarioSchema(...a),
    validateScenario: (...a: unknown[]) => validateScenario(...a),
    saveScenarioFile: (...a: unknown[]) => saveScenarioFile(...a),
    onConnectionStateChange: () => () => {},
  },
}));

const num: JsonSchema = { type: "number" };
const text: JsonSchema = { type: "string" };
const pair: JsonSchema = { type: "array", prefixItems: [num, num], items: false };
const point: JsonSchema = {
  type: "object",
  properties: { lat: num, lng: num, label: text },
  required: ["lat", "lng"],
};
const variant = (
  type: string,
  properties: Record<string, JsonSchema>,
  required: string[] = []
): JsonSchema => ({
  type: "object",
  properties: { type: { type: "string", const: type }, ...properties },
  required: ["type", ...required],
});

/** One action per kind of field the real format has. */
const schema: JsonSchema = {
  type: "object",
  properties: {
    name: text,
    description: text,
    duration: num,
    events: {
      type: "array",
      items: {
        type: "object",
        properties: {
          at: { type: "number", minimum: 0 },
          action: {
            oneOf: [
              variant("clear_incidents", { incidentIds: { type: "array", items: text } }),
              variant(
                "dispatch",
                {
                  vehicleId: text,
                  waypoints: { type: "array", items: point },
                },
                ["vehicleId", "waypoints"]
              ),
              variant("relocate_vehicle", { vehicleId: text, position: pair, destination: pair }, [
                "vehicleId",
                "position",
              ]),
              variant(
                "spawn_vehicles",
                {
                  count: { type: "integer" },
                  vehicleTypes: { type: "object", additionalProperties: { type: "integer" } },
                },
                ["count"]
              ),
              variant(
                "add_condition",
                {
                  condition: {
                    type: "object",
                    properties: {
                      target: {
                        type: "object",
                        properties: {
                          all: { type: "boolean" },
                          vehicleTypes: {
                            type: "array",
                            items: { type: "string", enum: ["car", "truck"] },
                          },
                        },
                      },
                      park: { type: "object", properties: { jitterMeters: num } },
                    },
                    required: ["target"],
                  },
                },
                ["condition"]
              ),
            ],
          },
        },
        required: ["at", "action"],
      },
    },
    assertions: {
      type: "array",
      items: {
        oneOf: [
          variant("job_failures", { atMost: { type: "integer", default: 0 }, label: text }),
          variant(
            "job_eta_percentile",
            {
              leg: { type: "string", enum: ["pickup", "dropoff"], default: "pickup" },
              lessThanSeconds: num,
              label: text,
            },
            ["lessThanSeconds"]
          ),
        ],
      },
    },
  },
  required: ["name", "duration", "events"],
};

const doc: ScenarioDocument = {
  name: "Night",
  duration: 100,
  events: [
    { at: 50, action: { type: "clear_incidents" } },
    { at: 10, action: { type: "dispatch", vehicleId: "7", waypoints: [{ lat: 1, lng: 2 }] } },
  ],
};

const onRun = vi.fn();
const onSaved = vi.fn();

function Harness({ pick, busy = false }: { pick?: PickControl; busy?: boolean }) {
  const { draft, selected } = useDraft();
  if (!draft) return null;
  return (
    <ScenarioEditor
      draft={draft}
      selected={selected}
      pick={pick}
      vehicles={[{ id: "7", name: "Van 7" }]}
      busy={busy}
      onSaved={onSaved}
      onRun={onRun}
    />
  );
}

const current = () => getDraftState().draft!.doc;

async function open(props: Parameters<typeof Harness>[0] = {}) {
  render(<Harness {...props} />);
  await screen.findByRole("region", { name: "Timeline" });
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  discardDraft();
  openDraft(doc, "night.json");
  getScenarioSchema.mockResolvedValue({ data: schema });
  validateScenario.mockResolvedValue({ data: { valid: true, issues: [], warnings: [] } });
  onRun.mockResolvedValue(undefined);
});

describe("ScenarioEditor", () => {
  it("lists events by time, whatever their order in the file", async () => {
    await open();
    const edits = screen.getAllByRole("button", { name: /^Edit event/ });
    expect(edits.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit event: Dispatch at 0:10",
      "Edit event: Clear incidents at 0:50",
    ]);
    expect(screen.getByText(/runs of this scenario are not graded/)).toBeInTheDocument();
  });

  it("says where an event takes place", async () => {
    const at = 1;
    const place = (lat: number, lng: number, label?: string) => ({ lat, lng, label });
    const places = {
      name: "Places",
      duration: 100,
      events: [
        {
          at,
          action: {
            type: "create_job",
            demand: 1,
            pickup: place(-1.28, 36.82, "Market"),
            dropoff: place(-1.29123456, 36.81),
          },
        },
        {
          at,
          action: {
            type: "dispatch",
            vehicleId: "v1",
            waypoints: [place(1, 2, "A"), place(1, 2, "B"), place(1, 2, "C")],
          },
        },
        { at, action: { type: "relocate_vehicle", vehicleId: "v1", position: [1.5, 2] } },
      ],
    } as ScenarioDocument;
    discardDraft();
    openDraft(places, null);
    await open();
    expect(screen.getByText("Market to -1.2912, 36.81, demand 1")).toBeInTheDocument();
    expect(screen.getByText("A to C, 1 stop between, vehicle id v1")).toBeInTheDocument();
    expect(screen.getByText("1.5, 2, vehicle id v1")).toBeInTheDocument();
  });

  it("takes a description of several lines", async () => {
    await open();
    const box = screen.getByLabelText("Description");
    fireEvent.change(box, { target: { value: "One\nTwo" } });
    expect(box.tagName).toBe("TEXTAREA");
    expect(current().description).toBe("One\nTwo");
  });

  it("moves an event with the keyboard, within the scenario", async () => {
    const user = await open();
    const handle = screen.getByRole("slider", { name: /Dispatch/ });
    expect(handle).toHaveAttribute("aria-valuenow", "10");
    act(() => handle.focus());
    await user.keyboard("{ArrowRight}{PageUp}");
    expect(current().events[1].at).toBe(21);
    await user.keyboard("{End}{ArrowRight}");
    expect(current().events[1].at).toBe(100);
    await user.keyboard("{Home}{ArrowLeft}");
    expect(current().events[1].at).toBe(0);
  });

  it("drags an event along the track", async () => {
    await open();
    const handle = screen.getByRole("slider", { name: /Dispatch/ });
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = () => true;
    handle.parentElement!.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;
    // jsdom has no PointerEvent coordinates; a mouse event of that type has.
    fireEvent(handle, new MouseEvent("pointermove", { bubbles: true, clientX: 150 }));
    expect(current().events[1].at).toBe(25);
  });

  it("adds an event at the selected time and changes its fields", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: /Edit event: Clear/ }));
    await user.selectOptions(screen.getByLabelText("Add event"), "spawn_vehicles");
    expect(current().events[2]).toEqual({ at: 50, action: { type: "spawn_vehicles" } });

    const form = screen.getByRole("group", { name: /^Edit Spawn vehicles/ });
    await user.type(within(form).getByLabelText("Count"), "3");
    await user.type(within(form).getByLabelText("Truck"), "2");
    expect(current().events[2].action).toEqual({
      type: "spawn_vehicles",
      count: 3,
      vehicleTypes: { truck: 2 },
    });
    await user.clear(within(form).getByLabelText("Truck"));
    expect(current().events[2].action).not.toHaveProperty("vehicleTypes");

    await user.selectOptions(within(form).getByLabelText("Action"), "dispatch");
    expect(current().events[2].action).toEqual({ type: "dispatch", vehicleId: "", waypoints: [] });
  });

  it("edits lists of names, optional groups and sets", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: /Edit event: Clear/ }));
    await user.type(screen.getByLabelText("Incident ids"), "a, b,");
    expect(current().events[0].action.incidentIds).toEqual(["a", "b"]);
    expect(screen.getByLabelText("Incident ids")).toHaveValue("a, b,");

    await user.selectOptions(screen.getByLabelText("Action"), "add_condition");
    await user.click(screen.getByRole("switch", { name: "All" }));
    await user.click(screen.getByRole("button", { name: "Truck" }));
    await user.click(screen.getByRole("switch", { name: "Park" }));
    await user.type(screen.getByLabelText("Jitter (m)"), "4");
    expect(current().events[0].action.condition).toEqual({
      target: { all: true, vehicleTypes: ["truck"] },
      park: { jitterMeters: 4 },
    });
    await user.click(screen.getByRole("switch", { name: "Park" }));
    await user.click(screen.getByRole("switch", { name: "All" }));
    expect(current().events[0].action.condition).toEqual({ target: { vehicleTypes: ["truck"] } });
  });

  it("takes points from the map, in the form each action wants", async () => {
    const pick: PickControl = { purpose: null, start: vi.fn(), cancel: vi.fn() };
    const user = await open({ pick });
    const answer = (at: [number, number]) => {
      const purpose = vi.mocked(pick.start).mock.lastCall![0];
      if (purpose.kind !== "scenario-point") throw new Error("wrong pick");
      act(() => purpose.onPick(at));
    };

    await user.click(screen.getByRole("button", { name: /Edit event: Dispatch/ }));
    await user.click(screen.getByRole("button", { name: "Pick on map: Waypoint 1" }));
    answer([-1.28333333333, 36.8]);
    await user.click(screen.getByRole("button", { name: "Pick on map: new waypoint" }));
    answer([-1.3, 36.9]);
    expect(current().events[1].action.waypoints).toEqual([
      { lat: -1.283333, lng: 36.8 },
      { lat: -1.3, lng: 36.9 },
    ]);

    await user.selectOptions(screen.getByLabelText("Action"), "relocate_vehicle");
    expect(current().events[1].action).toEqual({ type: "relocate_vehicle", vehicleId: "7" });
    await user.click(screen.getByRole("button", { name: "Pick on map: Position" }));
    answer([-1.3, 36.9]);
    expect(current().events[1].action.position).toEqual([-1.3, 36.9]);
    await user.type(screen.getByLabelText("Destination latitude"), "5");
    expect(current().events[1].action.destination).toEqual([5, null]);
    await user.click(screen.getByRole("button", { name: "Clear: Destination" }));
    expect(current().events[1].action).not.toHaveProperty("destination");
  });

  it("calls off a waiting pick when its event goes", async () => {
    const pick: PickControl = {
      purpose: { kind: "scenario-point", key: "events.1.action.waypoints.0", onPick: vi.fn() },
      start: vi.fn(),
      cancel: vi.fn(),
    };
    const user = await open({ pick });
    await user.click(screen.getByRole("button", { name: /Edit event: Dispatch/ }));
    vi.mocked(pick.cancel).mockClear();
    await user.click(screen.getByRole("button", { name: "Remove event" }));
    expect(pick.cancel).toHaveBeenCalled();
    expect(current().events).toHaveLength(1);
  });

  it("adds an assertion with its defaults left to the simulator", async () => {
    const user = await open();
    await user.selectOptions(screen.getByLabelText("Add assertion"), "job_eta_percentile");
    await user.type(screen.getByLabelText("Less than (s)"), "90");
    expect(screen.getByLabelText("Leg")).toHaveDisplayValue("Default (pickup)");
    await user.selectOptions(screen.getByLabelText("Leg"), "dropoff");
    expect(current().assertions).toEqual([
      { type: "job_eta_percentile", lessThanSeconds: 90, leg: "dropoff" },
    ]);
  });

  it("shows each problem at its field and holds back save and run", async () => {
    validateScenario.mockResolvedValue({
      data: {
        valid: false,
        issues: [
          { path: ["duration"], message: "Invalid input: expected number, received undefined" },
          { path: ["events", 1, "action", "vehicleId"], message: "no such vehicle" },
        ],
        warnings: [],
      },
    });
    const user = await open();
    expect(await screen.findByText("2 to fix")).toBeInTheDocument();
    expect(screen.getByLabelText("Duration (s)")).toHaveAccessibleDescription("Required");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Edit event: Dispatch/ }));
    expect(screen.getByLabelText("Vehicle id")).toHaveAccessibleDescription("no such vehicle");
  });

  it("says what is wrong with an unknown vehicle type and lets it be cleared", async () => {
    const message = 'Unknown vehicle type "van". Use car, truck, motorcycle, ambulance or bus';
    openDraft({
      ...doc,
      events: [{ at: 0, action: { type: "spawn_vehicles", count: 2, vehicleTypes: { van: 2 } } }],
    });
    validateScenario.mockResolvedValue({
      data: {
        valid: false,
        issues: [{ path: ["events", 0, "action", "vehicleTypes"], message }],
        warnings: [],
      },
    });
    const user = await open();
    await user.click(screen.getByRole("button", { name: /Edit event: Spawn/ }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Van"));
    expect(current().events[0].action).not.toHaveProperty("vehicleTypes");
  });

  it("shows what the simulator will ignore, without holding back, and can remove it", async () => {
    openDraft({ ...doc, variables: { fleetSize: 10 } });
    validateScenario.mockImplementation(async (sent: ScenarioDocument) => ({
      data: {
        valid: true,
        issues: [],
        warnings: sent.variables
          ? [{ path: ["variables"], message: "variables have no effect" }]
          : [],
      },
    }));
    const user = await open();
    expect(await screen.findByText("variables have no effect")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Remove variables" }));
    expect(current()).not.toHaveProperty("variables");
    await waitFor(() =>
      expect(screen.queryByText("variables have no effect")).not.toBeInTheDocument()
    );
  });

  it("warns about an event after the end", async () => {
    openDraft({ ...doc, duration: 20 });
    await open();
    expect(screen.getByText(/this event will not run/)).toBeInTheDocument();
  });

  it("saves over the file it opened, and asks before replacing another", async () => {
    saveScenarioFile.mockResolvedValueOnce({ data: { fileName: "night.json" } });
    const user = await open();
    await user.type(screen.getByLabelText("Description"), "x");
    expect(isDirty(getDraftState().draft)).toBe(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(saveScenarioFile).toHaveBeenCalledWith("night", { ...doc, description: "x" }, true);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(isDirty(getDraftState().draft)).toBe(false);

    saveScenarioFile.mockResolvedValue({ error: "day.json already exists", status: 409 });
    await user.click(screen.getByRole("button", { name: "Save" }));
    const name = await screen.findByLabelText("File name");
    await user.clear(name);
    await user.type(name, "day");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(saveScenarioFile).toHaveBeenLastCalledWith("day", expect.anything(), false);
    expect(await screen.findByRole("button", { name: "Replace" })).toBeInTheDocument();
  });

  it("runs the draft, but not over a run in progress", async () => {
    const user = await open();
    await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(onRun).toHaveBeenCalledWith(doc);
  });

  it("does not run while another scenario does", async () => {
    await open({ busy: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  });

  it("offers another try when the format cannot be read", async () => {
    getScenarioSchema.mockResolvedValueOnce({ error: "offline" });
    render(<Harness />);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Timeline" })).toBeInTheDocument();
  });
});

describe("assignLanes", () => {
  const at = (index: number, time: number) => ({ index, at: time, type: "x", invalid: false });

  it("separates events that would overlap and no others", () => {
    const lanes = assignLanes([at(0, 50), at(1, 10), at(2, 11), at(3, 90)], 100);
    expect(Object.fromEntries(lanes)).toEqual({ 0: 0, 1: 0, 2: 1, 3: 0 });
  });
});
