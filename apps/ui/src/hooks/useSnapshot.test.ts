import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceWorldChange } from "@/data/worldChange";
import client from "@/utils/client";
import { loadOnEveryConnection } from "@/utils/loadAndResync";
import { useSnapshot, type SnapshotOptions } from "./useSnapshot";

vi.mock("@/utils/client", () => ({ default: { onConnect: vi.fn(), offConnect: vi.fn() } }));

const connect = () => vi.mocked(client.onConnect).mock.calls[0][0]();

function setup(options: Partial<SnapshotOptions<number>> = {}) {
  const fetch = vi.fn().mockResolvedValue({ data: 1 });
  const receive = vi.fn();
  const hook = renderHook(() => useSnapshot({ fetch, receive, ...options }));
  return { ...hook, fetch, receive };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSnapshot", () => {
  it("reads once for the page and its first connection, and again when reconnected", async () => {
    const { fetch, receive } = setup();
    await act(async () => {});
    expect(receive).toHaveBeenCalledExactlyOnceWith({ data: 1 });
    await act(async () => connect());
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => connect());
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => announceWorldChange("map"));
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("reads again on the first connection when nothing answered before it", async () => {
    const fetch = vi.fn().mockResolvedValue({ data: undefined, error: "down" });
    const { receive } = setup({ fetch, warning: "useThings: failed to fetch things" });
    await act(async () => {});
    expect(receive).toHaveBeenCalledWith({ data: undefined, error: "down" });
    expect(console.warn).toHaveBeenCalledWith("useThings: failed to fetch things", "down");
    await act(async () => connect());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("receives a thrown error like a refusal", async () => {
    const { receive } = setup({ fetch: () => Promise.reject(new Error("boom")) });
    await act(async () => {});
    expect(receive).toHaveBeenCalledWith({ data: undefined, error: "boom" });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("listens while mounted, and can be read again from a message", async () => {
    let reset = () => {};
    const stop = vi.fn();
    const listen = vi.fn((reload: () => Promise<void>) => {
      reset = () => void reload();
      return stop;
    });
    const { fetch, rerender, unmount } = setup({ listen });
    await act(async () => reset());
    expect(fetch).toHaveBeenCalledTimes(2);
    rerender();
    expect(listen).toHaveBeenCalledOnce();
    unmount();
    expect(stop).toHaveBeenCalledOnce();
    expect(client.offConnect).toHaveBeenCalledOnce();
  });

  it("uses the latest callbacks", async () => {
    const receive = vi.fn();
    const { result, rerender } = renderHook(
      ({ n }) =>
        useSnapshot({ fetch: async () => ({ data: n }), receive: ({ data }) => receive(n, data) }),
      { initialProps: { n: 1 } }
    );
    rerender({ n: 2 });
    receive.mockClear();
    await act(() => result.current());
    expect(receive).toHaveBeenCalledWith(2, 2);
  });

  it("drops an answer that comes after it is gone", async () => {
    let answer = (_: { data: number }) => {};
    const fetch = () => new Promise<{ data: number }>((resolve) => (answer = resolve));
    const { receive, unmount } = setup({ fetch });
    unmount();
    await act(async () => answer({ data: 1 }));
    expect(receive).not.toHaveBeenCalled();
  });

  it("takes another way to know when to read again", async () => {
    const { fetch } = setup({ resync: loadOnEveryConnection });
    await act(async () => {});
    await act(async () => connect());
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => announceWorldChange("map"));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
