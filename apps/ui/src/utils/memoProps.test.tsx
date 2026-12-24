import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { memoProps } from "./memoProps";

describe("memoProps", () => {
  const setup = (first: object, options?: { arrays: boolean }) => {
    const body = vi.fn(() => null);
    const Component = memoProps(body as (props: object) => null, options);
    const { rerender } = render(<Component {...first} />);
    return (next: object) => {
      body.mockClear();
      rerender(<Component {...next} />);
      return body.mock.calls.length > 0;
    };
  };
  const run = () => {};
  const list = [1, 2];

  it("skips a render whose props say the same, however they are wrapped", () => {
    const rerenders = setup({ a: 1, run, list, badge: { jobs: { count: 2, tone: "error" } } });
    expect(rerenders({ a: 1, run, list, badge: { jobs: { count: 2, tone: "error" } } })).toBe(
      false
    );
  });

  it("renders when a value, a function, or a key changed", () => {
    const props = { a: 1, run, badge: { jobs: { count: 2 } } };
    expect(setup(props)({ ...props, a: 2 })).toBe(true);
    expect(setup(props)({ ...props, run: () => {} })).toBe(true);
    expect(setup(props)({ ...props, badge: { jobs: { count: 3 } } })).toBe(true);
    expect(setup(props)({ ...props, badge: {} })).toBe(true);
    expect(setup(props)({ ...props, badge: { jobs: { count: 2 }, faults: undefined } })).toBe(true);
  });

  it("compares what is in an array when asked to", () => {
    const leds = (tone: string) => ({
      leds: [
        { key: "ws", tone },
        { key: "sim", tone: "ok" },
      ],
    });
    expect(setup(leds("ok"), { arrays: true })(leds("ok"))).toBe(false);
    expect(setup(leds("ok"), { arrays: true })(leds("idle"))).toBe(true);
    expect(setup({ list }, { arrays: true })({ list: [1, 2, 3] })).toBe(true);
    expect(setup({ list }, { arrays: true })({ list: { 0: 1, 1: 2 } })).toBe(true);
  });

  // The vehicle list is a new array around objects that are updated in place:
  // comparing what is in it would find no difference and freeze the screen.
  it("renders for a new array, map or element, whatever is in it", () => {
    const props = { list, map: new Map(), child: <i /> };
    expect(setup(props)({ ...props, list: [...list] })).toBe(true);
    expect(setup(props)({ ...props, map: new Map() })).toBe(true);
    expect(setup(props)({ ...props, child: <i /> })).toBe(true);
  });
});
