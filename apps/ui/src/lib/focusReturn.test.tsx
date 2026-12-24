import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useInteractionKeyboard } from "@/hooks/useInteractionMode";
import { clickedControl, useFocusReturn } from "./focusReturn";

afterEach(() => {
  clickedControl.current = null;
});

const onPlayPause = vi.fn();
const noop = () => {};

/** A tool that takes the place of the key that starts it. */
function Tool({ id }: { id?: string }) {
  const [open, setOpen] = useState(false);
  const remember = useFocusReturn(open, { fallbackId: "fallback" });
  useInteractionKeyboard(
    {
      modeKind: "browse",
      canConfirmMode: false,
      hasSelection: false,
      panelOpen: false,
      overlayOpen: false,
    },
    {
      onExitMode: noop,
      onConfirmMode: noop,
      onClearSelection: noop,
      onClosePanel: noop,
      onPlayPause,
    }
  );
  return (
    <>
      {open ? (
        <button key="done" type="button" onClick={() => setOpen(false)}>
          Done
        </button>
      ) : (
        <button
          key="start"
          type="button"
          id={id}
          onClick={() => {
            remember();
            setOpen(true);
          }}
        >
          Start
        </button>
      )}
      <button type="button" id="fallback">
        New
      </button>
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });

describe("useFocusReturn", () => {
  it("finds the redrawn key again, which Space then presses", async () => {
    const user = userEvent.setup();
    onPlayPause.mockClear();
    render(<Tool id="start" />);
    button("Start").focus();
    await user.keyboard("{Enter}");
    button("Done").focus();
    await user.keyboard("{Enter}");
    expect(button("Start")).toHaveFocus();
    await user.keyboard(" ");
    expect(button("Done")).toBeInTheDocument();
    expect(onPlayPause).not.toHaveBeenCalled();
  });

  it("leaves Space with the simulation for somebody who used the pointer", async () => {
    const user = userEvent.setup();
    onPlayPause.mockClear();
    render(<Tool id="start" />);
    await user.click(button("Start"));
    await user.click(button("Done"));
    expect(button("Start")).toHaveFocus();
    await user.keyboard(" ");
    expect(onPlayPause).toHaveBeenCalledOnce();
    expect(button("Start")).toBeInTheDocument();
  });

  it("falls back when the key is gone for good", async () => {
    const user = userEvent.setup();
    render(<Tool />);
    button("Start").focus();
    await user.keyboard("{Enter}");
    button("Done").focus();
    await user.keyboard("{Enter}");
    expect(button("New")).toHaveFocus();
  });
});
