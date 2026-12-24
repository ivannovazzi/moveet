import { beforeEach, describe, expect, it, vi } from "vitest";
import { announceWorldChange } from "@/data/worldChange";
import client from "./client";
import { loadAndResync } from "./loadAndResync";

vi.mock("./client", () => ({ default: { onConnect: vi.fn(), offConnect: vi.fn() } }));

const connect = () => vi.mocked(client.onConnect).mock.calls[0][0]();
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => vi.clearAllMocks());

describe("loadAndResync", () => {
  it("loads once for the page load and its first connection, then on every connection", async () => {
    const load = vi.fn().mockResolvedValue(true);
    loadAndResync(load);
    await settle();
    connect();
    expect(load).toHaveBeenCalledTimes(1);
    connect();
    expect(load).toHaveBeenCalledTimes(2);
    connect();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("does not load again while the first load is under way", () => {
    const load = vi.fn().mockReturnValue(new Promise(() => {}));
    loadAndResync(load);
    connect();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads on the first connection when the first load failed", async () => {
    const load = vi.fn().mockResolvedValue(false);
    loadAndResync(load);
    await settle();
    connect();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(["map", "replay-ended"] as const)("loads again after: %s", (change) => {
    const load = vi.fn().mockResolvedValue(true);
    const stop = loadAndResync(load);
    announceWorldChange(change);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
  });

  it.each(["replay-started", "new-run"] as const)("does not load again after: %s", (change) => {
    const load = vi.fn().mockResolvedValue(true);
    const stop = loadAndResync(load);
    announceWorldChange(change);
    expect(load).toHaveBeenCalledTimes(1);
    stop();
  });

  it("stops listening on cleanup", () => {
    const load = vi.fn().mockResolvedValue(true);
    const stop = loadAndResync(load);
    stop();
    announceWorldChange("map");
    expect(load).toHaveBeenCalledTimes(1);
    expect(client.offConnect).toHaveBeenCalledWith(vi.mocked(client.onConnect).mock.calls[0][0]);
  });
});
