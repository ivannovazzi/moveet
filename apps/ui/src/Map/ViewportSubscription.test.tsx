import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nextCoverage } from "@/lib/viewportCoverage";
import client from "@/utils/client";
import ViewportSubscription, { setViewport } from "./ViewportSubscription";

vi.mock("@/utils/client", () => ({
  default: { subscribe: vi.fn(), onConnectionStateChange: vi.fn(() => () => {}) },
}));

const box = (minLat: number) => ({ minLat, maxLat: minLat + 1, minLng: 0, maxLng: 1 });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  act(() => setViewport(null));
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("subscribes to where the map is, without rendering what is around it", () => {
  const parent = vi.fn();
  function Parent() {
    parent();
    return <ViewportSubscription />;
  }
  render(<Parent />);
  act(() => setViewport(box(0)));
  act(() => setViewport(box(1)));
  act(() => vi.advanceTimersByTime(200));

  expect(client.subscribe).toHaveBeenCalledExactlyOnceWith({
    bbox: nextCoverage(null, box(1)),
    outside: true,
  });
  expect(parent).toHaveBeenCalledTimes(1);
});
