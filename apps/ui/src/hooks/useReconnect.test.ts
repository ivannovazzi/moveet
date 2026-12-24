import { beforeEach, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ConnectionStateInfo } from "@/utils/wsClient";
import { useReconnect } from "./useReconnect";

const off = vi.fn();
let emit: (state: ConnectionStateInfo["state"]) => void;
vi.mock("@/utils/client", () => ({
  default: {
    onConnectionStateChange: (handler: (info: ConnectionStateInfo) => void) => {
      emit = (state) => handler({ state, attempt: 0, maxAttempts: 10 });
      return off;
    },
  },
}));

beforeEach(() => vi.clearAllMocks());

it("calls back once for each time the connection comes back", () => {
  const back = vi.fn();
  const { unmount } = renderHook(() => useReconnect(back));
  // The state at the time of mounting is not news.
  emit("connected");
  expect(back).not.toHaveBeenCalled();
  emit("reconnecting");
  emit("reconnecting");
  emit("connected");
  emit("connected");
  expect(back).toHaveBeenCalledTimes(1);
  unmount();
  expect(off).toHaveBeenCalled();
});
