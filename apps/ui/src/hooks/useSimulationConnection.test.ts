import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onWorldChange } from "@/data/worldChange";
import { toast } from "@/lib/toast";
import client from "@/utils/client";
import type { SimulationStatus } from "@/types";
import { useSimulationConnection } from "./useSimulationConnection";

vi.mock("@/lib/toast", () => ({ toast: { info: vi.fn() } }));
vi.mock("@/utils/client", () => {
  const names = ["Connect", "Disconnect", "Analytics", "Status", "Clock", "Reset"];
  const handlers = names.flatMap((name) => [`on${name}`, `off${name}`]);
  return {
    default: {
      ...Object.fromEntries(handlers.map((name) => [name, vi.fn()])),
      getVehicles: vi.fn(),
      getStatus: vi.fn(),
      connectWebSocket: vi.fn(),
      disconnect: vi.fn(),
    },
  };
});

const status = (running: boolean): SimulationStatus => ({ interval: 500, running, ready: true });
const setVehicles = vi.fn();
const onReset = vi.fn();
const connect = () =>
  act(async () => {
    for (const [handler] of vi.mocked(client.onConnect).mock.calls) handler();
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.getVehicles).mockResolvedValue({ data: [] });
});

it("reads the status again on a later connection, when it may have changed unseen", async () => {
  vi.mocked(client.getStatus).mockResolvedValue({ data: status(false) });
  const { result } = renderHook(() => useSimulationConnection({ setVehicles, onReset }));
  await connect();
  expect(client.getStatus).toHaveBeenCalledOnce();
  expect(result.current.status.running).toBe(false);

  // Restarted and started while the socket was down: no message told us.
  vi.mocked(client.getStatus).mockResolvedValue({ data: status(true) });
  await connect();
  expect(result.current.status.running).toBe(true);
});

describe("a new run", () => {
  const says = (instanceId: string, resets = 0) =>
    vi.mocked(client.getStatus).mockResolvedValue({
      data: { ...status(false), instanceId, resets },
    });
  const newRun = vi.fn();
  let stop = () => {};

  beforeEach(async () => {
    stop = onWorldChange(newRun);
    says("a");
    renderHook(() => useSimulationConnection({ setVehicles, onReset }));
    await connect();
  });
  afterEach(() => stop());

  it("is not what a dropped connection comes back to", async () => {
    await connect();
    await connect();
    expect(toast.info).not.toHaveBeenCalled();
    expect(newRun).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
  });

  it("is noticed and said once when the simulator restarted", async () => {
    says("b");
    await connect();
    await connect();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^The simulator restarted/),
      expect.anything()
    );
    expect(newRun).toHaveBeenCalledExactlyOnceWith("new-run");
    expect(onReset).toHaveBeenCalledOnce();
  });

  it("is noticed when a reset happened while disconnected", async () => {
    says("a", 1);
    await connect();
    await connect();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^The simulation was reset/),
      expect.anything()
    );
    expect(newRun).toHaveBeenCalledOnce();
  });

  it("needs no words after a reset that was heard", async () => {
    const heard = vi.mocked(client.onReset).mock.calls[0][0];
    act(() => heard({ vehicles: [], directions: [] }));
    says("a", 1);
    await connect();
    expect(newRun).toHaveBeenCalledExactlyOnceWith("new-run");
    expect(toast.info).not.toHaveBeenCalled();
  });
});
