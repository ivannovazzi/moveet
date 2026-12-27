import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runMutation } from "./runMutation";

const setError = vi.fn();

beforeEach(() => {
  setError.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("drops the last error, then hands back the answer", async () => {
  const call = vi.fn(async () => {
    expect(setError).toHaveBeenCalledExactlyOnceWith(null);
    return { data: 7 };
  });
  expect(await runMutation("useFleets: createFleet", setError, call)).toEqual({ data: 7 });
  expect(setError).toHaveBeenCalledOnce();
  expect(console.warn).not.toHaveBeenCalled();
});

it("keeps and logs why it was refused", async () => {
  const refusal = { data: undefined, error: "Name taken", status: 409 };
  expect(await runMutation("useFleets: createFleet", setError, async () => refusal)).toBe(refusal);
  expect(setError).toHaveBeenLastCalledWith("Name taken");
  expect(console.warn).toHaveBeenCalledWith("useFleets: createFleet failed", "Name taken");
});

it.each([
  [new Error("Network error"), "Network error"],
  ["odd", "Unknown error"],
])("answers with an error instead of throwing: %s", async (thrown, error) => {
  const res = await runMutation("useFleets: createFleet", setError, () => Promise.reject(thrown));
  expect(res).toEqual({ data: undefined, error });
  expect(setError).toHaveBeenLastCalledWith(error);
});
