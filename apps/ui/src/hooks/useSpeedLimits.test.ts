import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { handleMapStatus, resetMapRevision } from "@/data/mapRevision";
import type { MapStatusPayload } from "@/utils/wsTypes";
import { useSpeedLimits } from "./useSpeedLimits";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/utils/httpClient", () => ({
  HttpClient: class {
    get = get;
  },
}));

const sign = (id: string) => ({ id, speed: 50, coordinates: [0, 0], highway: "primary" });
const active = (id: string) =>
  act(async () => {
    handleMapStatus({ status: "active", map: { id } } as MapStatusPayload);
  });

it("shows the signs of the map that is active, not of the one before", async () => {
  resetMapRevision();
  await active("one");
  get.mockResolvedValue({ data: [sign("one")] });
  const { result } = renderHook(() => useSpeedLimits());
  await vi.waitFor(() => expect(result.current.signs).toEqual([sign("one")]));

  get.mockResolvedValue({ data: [sign("two")] });
  await active("two");
  await vi.waitFor(() => expect(result.current.signs).toEqual([sign("two")]));
});
