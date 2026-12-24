import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import client from "@/utils/client";
import type { SimulationStatus } from "@/types";
import { useSimulationConnection } from "./useSimulationConnection";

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
