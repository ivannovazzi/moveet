import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useReplay } from "./useReplay";
import client from "@/utils/client";
import { onWorldChange } from "@/data/worldChange";
import { toast } from "@/lib/toast";
import type { ReplayStatus } from "@/types";

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
vi.mock("@/utils/client", () => ({
  default: {
    getReplayStatus: vi.fn(),
    getStatus: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
    onReplayStatus: vi.fn(),
    offReplayStatus: vi.fn(),
    startReplay: vi.fn(),
    pauseReplay: vi.fn(),
    resumeReplay: vi.fn(),
    stopReplay: vi.fn(),
    seekReplay: vi.fn(),
    setReplaySpeed: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.getReplayStatus).mockResolvedValue({ data: { mode: "live" } });
  vi.mocked(client.getStatus).mockResolvedValue({ data: undefined });
  vi.mocked(client.onReplayStatus).mockImplementation(() => {});
  vi.mocked(client.startReplay).mockResolvedValue({ data: undefined });
  vi.mocked(client.pauseReplay).mockResolvedValue({ data: undefined });
  vi.mocked(client.resumeReplay).mockResolvedValue({ data: undefined });
  vi.mocked(client.stopReplay).mockResolvedValue({ data: undefined });
  vi.mocked(client.seekReplay).mockResolvedValue({ data: undefined });
  vi.mocked(client.setReplaySpeed).mockResolvedValue({ data: undefined });
});

describe("useReplay", () => {
  it("initializes with live mode replay status", () => {
    const { result } = renderHook(() => useReplay());

    expect(result.current.replayStatus).toEqual({ mode: "live" });
  });

  it("subscribes to WS replay status updates on mount", () => {
    renderHook(() => useReplay());

    expect(client.onReplayStatus).toHaveBeenCalledOnce();
  });

  it("updates replayStatus when WS sends a status update", () => {
    const { result } = renderHook(() => useReplay());

    const handler = vi.mocked(client.onReplayStatus).mock.calls[0][0];
    const wsStatus: ReplayStatus = {
      mode: "replay",
      file: "recording.json",
      progress: 0.5,
      duration: 120000,
      currentTime: 60000,
      speed: 2,
      paused: false,
    };

    act(() => {
      handler(wsStatus);
    });

    expect(result.current.replayStatus).toEqual(wsStatus);
  });

  it("announces a replay once when it starts and once when it ends", () => {
    const seen = vi.fn();
    const stop = onWorldChange(seen);
    renderHook(() => useReplay());
    const handler = vi.mocked(client.onReplayStatus).mock.calls[0][0];

    act(() => handler({ mode: "live" }));
    act(() => handler({ mode: "replay" }));
    act(() => handler({ mode: "replay" }));
    act(() => handler({ mode: "live" }));
    act(() => handler({ mode: "live" }));
    expect(seen.mock.calls).toEqual([["replay-started"], ["replay-ended"]]);
    stop();
  });

  it.each([
    [false, 1],
    [true, 0],
  ])(
    "after a replay, with the simulation running: %s, says it is paused %i times",
    async (running, times) => {
      vi.mocked(client.getStatus).mockResolvedValue({
        data: { interval: 500, ready: true, running },
      });
      renderHook(() => useReplay());
      const handler = vi.mocked(client.onReplayStatus).mock.calls[0][0];
      await act(async () => {}); // the status read at page load
      await act(async () => handler({ mode: "replay" }));
      await act(async () => handler({ mode: "live" }));
      expect(client.getStatus).toHaveBeenCalledOnce();
      expect(toast.info).toHaveBeenCalledTimes(times);
    }
  );

  it("says why a replay did not start", async () => {
    vi.mocked(client.startReplay).mockResolvedValue({ error: "Recording not found: a.ndjson" });
    const { result } = renderHook(() => useReplay());
    await act(() => result.current.startReplay("a.ndjson"));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Could not start the replay. Recording not found: a.ndjson"
    );
  });

  it("startReplay calls client.startReplay with file and speed", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.startReplay("recording.json", 2);
    });

    expect(client.startReplay).toHaveBeenCalledWith("recording.json", 2);
  });

  it("startReplay calls client.startReplay with file only (no speed)", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.startReplay("recording.json");
    });

    expect(client.startReplay).toHaveBeenCalledWith("recording.json", undefined);
  });

  it("pauseReplay calls client.pauseReplay", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.pauseReplay();
    });

    expect(client.pauseReplay).toHaveBeenCalledOnce();
  });

  it("resumeReplay calls client.resumeReplay", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.resumeReplay();
    });

    expect(client.resumeReplay).toHaveBeenCalledOnce();
  });

  it("stopReplay calls client.stopReplay", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.stopReplay();
    });

    expect(client.stopReplay).toHaveBeenCalledOnce();
  });

  it("seekReplay calls client.seekReplay with timestamp", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.seekReplay(45000);
    });

    expect(client.seekReplay).toHaveBeenCalledWith(45000);
  });

  it("setReplaySpeed calls client.setReplaySpeed with speed", async () => {
    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.setReplaySpeed(4);
    });

    expect(client.setReplaySpeed).toHaveBeenCalledWith(4);
  });

  it("tracks multiple WS status transitions", () => {
    const { result } = renderHook(() => useReplay());

    const handler = vi.mocked(client.onReplayStatus).mock.calls[0][0];

    act(() => {
      handler({ mode: "replay", file: "rec.json", paused: false, speed: 1 });
    });
    expect(result.current.replayStatus.mode).toBe("replay");

    act(() => {
      handler({ mode: "replay", file: "rec.json", paused: true, speed: 1 });
    });
    expect(result.current.replayStatus.paused).toBe(true);

    act(() => {
      handler({ mode: "live" });
    });
    expect(result.current.replayStatus).toEqual({ mode: "live" });
  });
});

describe("useReplay error handling", () => {
  it("startReplay sets error on API error", async () => {
    vi.mocked(client.startReplay).mockResolvedValue({
      error: "File not found",
    });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.startReplay("missing.json", 1);
    });

    expect(result.current.error).toBe("File not found");
  });

  it("pauseReplay sets error on failure", async () => {
    vi.mocked(client.pauseReplay).mockResolvedValue({ error: "Not playing" });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.pauseReplay();
    });

    expect(result.current.error).toBe("Not playing");
  });

  it("resumeReplay sets error on failure", async () => {
    vi.mocked(client.resumeReplay).mockResolvedValue({ error: "Not paused" });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.resumeReplay();
    });

    expect(result.current.error).toBe("Not paused");
  });

  it("stopReplay sets error on failure", async () => {
    vi.mocked(client.stopReplay).mockResolvedValue({
      error: "No replay active",
    });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.stopReplay();
    });

    expect(result.current.error).toBe("No replay active");
  });

  it("seekReplay sets error on failure", async () => {
    vi.mocked(client.seekReplay).mockResolvedValue({
      error: "Timestamp out of range",
    });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.seekReplay(999999);
    });

    expect(result.current.error).toBe("Timestamp out of range");
  });

  it("setReplaySpeed sets error on failure", async () => {
    vi.mocked(client.setReplaySpeed).mockResolvedValue({
      error: "Invalid speed",
    });

    const { result } = renderHook(() => useReplay());

    await act(async () => {
      await result.current.setReplaySpeed(-1);
    });

    expect(result.current.error).toBe("Invalid speed");
  });
});

describe("useReplay on connecting", () => {
  const replaying: ReplayStatus = { mode: "replay", file: "recording.json", progress: 0.5 };

  it("shows a replay that was already running when the page loaded", async () => {
    vi.mocked(client.getReplayStatus).mockResolvedValue({ data: replaying });
    const { result } = renderHook(() => useReplay());
    await vi.waitFor(() => expect(result.current.replayStatus).toEqual(replaying));
  });

  it("leaves a replay that a simulator restart ended", async () => {
    vi.mocked(client.getReplayStatus).mockResolvedValue({ data: replaying });
    const { result } = renderHook(() => useReplay());
    await vi.waitFor(() => expect(result.current.replayStatus.mode).toBe("replay"));

    const connect = vi.mocked(client.onConnect).mock.calls[0][0];
    act(() => connect()); // the page's first connection
    vi.mocked(client.getReplayStatus).mockResolvedValue({ data: { mode: "live" } });
    await act(async () => connect());
    expect(result.current.replayStatus).toEqual({ mode: "live" });
  });
});
