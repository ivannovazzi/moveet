import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RecordingToScenario from "./RecordingToScenario";

const convertRecording = vi.fn();
const saveScenarioFile = vi.fn();
vi.mock("@/utils/client", () => ({
  default: {
    convertRecording: (...a: unknown[]) => convertRecording(...a),
    saveScenarioFile: (...a: unknown[]) => saveScenarioFile(...a),
  },
}));

const scenario = { name: "Run 1", duration: 60, events: [] };

beforeEach(() => {
  vi.clearAllMocks();
  convertRecording.mockResolvedValue({ data: scenario });
  saveScenarioFile.mockResolvedValue({ data: { fileName: "run-1.json", eventCount: 2 } });
});

async function openDialog() {
  const user = userEvent.setup();
  render(<RecordingToScenario fileName="Run 1.ndjson" />);
  await user.click(
    screen.getByRole("button", { name: "Save recording Run 1.ndjson as a scenario" })
  );
  return user;
}

describe("RecordingToScenario", () => {
  it("converts the recording and saves the result under the chosen name", async () => {
    const user = await openDialog();
    await user.type(screen.getByLabelText("Scenario name"), "Morning");
    const file = screen.getByLabelText("File name");
    expect(file).toHaveValue("run-1");
    await user.clear(file);
    await user.type(file, "morning");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(convertRecording).toHaveBeenCalledWith({
      file: "Run 1.ndjson",
      name: "Morning",
      description: undefined,
    });
    expect(saveScenarioFile).toHaveBeenCalledWith("morning", scenario, false);
  });

  it("asks before replacing a file, and asks again for another name", async () => {
    const user = await openDialog();
    saveScenarioFile.mockResolvedValueOnce({ error: "run-1.json already exists", status: 409 });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("run-1.json already exists");

    await user.type(screen.getByLabelText("File name"), "2");
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("File name"), "{Backspace}");
    await user.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(saveScenarioFile).toHaveBeenLastCalledWith("run-1", scenario, true);
  });

  it("shows why a recording cannot be converted and stays open", async () => {
    const user = await openDialog();
    convertRecording.mockResolvedValue({ error: "not a readable recording" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not a readable recording");
    expect(saveScenarioFile).not.toHaveBeenCalled();
  });
});
