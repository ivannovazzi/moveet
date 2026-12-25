import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import type { RoadNetwork } from "@/types";

type DeckProps = {
  onClick: (info: { coordinate?: number[] }, event: { srcEvent: Partial<MouseEvent> }) => void;
};
const { deck } = vi.hoisted(() => ({ deck: { props: null as unknown } }));
vi.mock("@deck.gl/react", async () => {
  const { useEffect } = await import("react");
  return {
    // Deck makes its own event root a tab stop, then reports that it loaded.
    default: (props: { onLoad?: () => void }) => {
      deck.props = props;
      // biome-ignore lint/correctness/useExhaustiveDependencies: deck loads once.
      useEffect(() => props.onLoad?.(), []);
      return <div className="deck-events-root" data-testid="canvas" tabIndex={0} />;
    },
  };
});
vi.mock("@luma.gl/webgl", () => ({ webgl2Adapter: {} }));
vi.mock("@/hooks/useResizeObserver", async () => {
  const { useRef } = await import("react");
  return { useResizeObserver: () => [useRef(null), { width: 800, height: 600 }] };
});

import { DeckGLMap } from "./DeckGLMap";

const NETWORK: RoadNetwork = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [36.6, -1.4],
          [37.0, -1.1],
        ],
      },
      properties: {},
    },
  ],
};

function setup() {
  const onClick = vi.fn();
  const onContextClick = vi.fn();
  const { getByTestId } = render(
    <DeckGLMap data={NETWORK} onClick={onClick} onContextClick={onContextClick} />
  );
  const canvas = getByTestId("canvas");
  /** What deck reports for a short press, up to 550 ms after the button went down. */
  const tap = (button: number) =>
    (deck.props as DeckProps).onClick({ coordinate: [36.8, -1.2] }, { srcEvent: { button } });
  return { onClick, onContextClick, canvas, tap };
}

describe("DeckGLMap clicks", () => {
  beforeEach(() => {
    deck.props = null;
  });

  it("reports a primary click with its position", () => {
    const { onClick, canvas, tap } = setup();
    fireEvent.pointerDown(canvas, { button: 0 });
    tap(0);
    expect(onClick).toHaveBeenCalledWith({ button: 0 }, [36.8, -1.2]);
  });

  it("does not report the tap deck makes of a short right click", () => {
    const { onClick, onContextClick, canvas, tap } = setup();
    fireEvent.pointerDown(canvas, { button: 2 });
    fireEvent.contextMenu(canvas, { button: 2 });
    tap(2);
    expect(onContextClick).toHaveBeenCalledOnce();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not report the tap after a Ctrl+click opened the menu, and reports the next one", () => {
    const { onClick, canvas, tap } = setup();
    fireEvent.pointerDown(canvas, { button: 0, ctrlKey: true });
    fireEvent.contextMenu(canvas, { button: 0, ctrlKey: true });
    tap(0);
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.pointerDown(canvas, { button: 0 });
    tap(0);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("DeckGLMap pointer", () => {
  it("says when the pointer goes straight from the map to something above it", () => {
    const onPointerLeave = vi.fn();
    const { getByTestId } = render(<DeckGLMap data={NETWORK} onPointerLeave={onPointerLeave} />);
    fireEvent.pointerMove(getByTestId("canvas"));
    expect(onPointerLeave).not.toHaveBeenCalled();
    fireEvent.pointerOut(getByTestId("canvas"), { relatedTarget: document.body });
    expect(onPointerLeave).toHaveBeenCalledOnce();
  });
});

describe("DeckGLMap tooltip", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** The map with a vehicle under the pointer, and the moves deck hears of after that. */
  function hover() {
    let isThere = true;
    const { getByTestId, unmount } = render(
      <DeckGLMap data={NETWORK} getTooltip={() => (isThere ? "KBX 101" : null)} />
    );
    const canvas = getByTestId("canvas");
    const pick = () =>
      (deck.props as { getTooltip: (info: object) => unknown }).getTooltip({ layer: null });
    fireEvent.mouseMove(canvas, { clientX: 120, clientY: 80 });
    pick();
    const moves: MouseEvent[] = [];
    canvas.addEventListener("mousemove", (event) => {
      moves.push(event);
      pick();
    });
    const drivesOff = () => {
      isThere = false;
    };
    return { canvas, moves, drivesOff, unmount };
  }

  it("looks again under a resting pointer, until the vehicle has left", () => {
    const { moves, drivesOff } = hover();
    vi.advanceTimersByTime(1000);
    expect(moves.length).toBeGreaterThanOrEqual(3);
    expect(moves[0]).toMatchObject({ clientX: 120, clientY: 80, buttons: 0, bubbles: false });

    drivesOff();
    vi.advanceTimersByTime(500);
    const seen = moves.length;
    vi.advanceTimersByTime(5000);
    expect(moves).toHaveLength(seen);
  });

  it("leaves a drag alone, and a pointer that is off the map", () => {
    const { canvas, moves } = hover();
    fireEvent.mouseDown(canvas, { clientX: 120, clientY: 80, buttons: 1 });
    vi.advanceTimersByTime(1000);
    expect(moves).toHaveLength(0);
    fireEvent.mouseUp(canvas, { clientX: 120, clientY: 80, buttons: 0 });
    vi.advanceTimersByTime(1000);
    const seen = moves.length;
    expect(seen).toBeGreaterThan(0);
    fireEvent.mouseLeave(canvas.parentElement as HTMLElement);
    vi.advanceTimersByTime(1000);
    expect(moves).toHaveLength(seen);
  });
});

describe("DeckGLMap keyboard access", () => {
  it("is one tab stop, and it has a name", () => {
    const { container, getByRole } = render(<DeckGLMap data={NETWORK} />);
    const stops = container.querySelectorAll('[tabindex="0"]');
    expect(stops).toHaveLength(1);
    expect(getByRole("region", { name: "Map" })).toBe(stops[0]);
  });
});
