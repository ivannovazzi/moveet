import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useModeGuard } from "@/hooks/useModeGuard";
import { Tip } from "@/components/ui/tip";
import GuardPrompt from "./GuardPrompt";

afterEach(() => vi.clearAllMocks());

const reset = vi.fn();

/** A key that asks, drawn only while nothing is asked, as in the dock. */
function Harness({ dirty = null }: { dirty?: string | null }) {
  const guard = useModeGuard(dirty);
  const ask = () => guard.request(reset, dirty ? undefined : { loses: "this run", label: "Reset" });
  return (
    <>
      {guard.pending ? (
        <GuardPrompt pending={guard.pending} onConfirm={guard.confirm} onDismiss={guard.dismiss} />
      ) : (
        <button type="button" id="dock-reset" onClick={ask}>
          Ask
        </button>
      )}
      <Tip label="Another key">
        <button type="button">Elsewhere</button>
      </Tip>
      <input aria-label="A field" />
    </>
  );
}

const asked = () => screen.queryByRole("alertdialog");

async function ask(dirty?: string) {
  const user = userEvent.setup();
  render(<Harness dirty={dirty} />);
  screen.getByRole("button", { name: "Ask" }).focus();
  await user.keyboard("{Enter}");
  expect(asked()).toBeInTheDocument();
  return user;
}

describe("Escape on the question", () => {
  it.each([undefined, "4-point zone"])("keeps, wherever the focus is (mode: %s)", async (dirty) => {
    const user = await ask(dirty);
    await user.tab();
    await user.tab();
    // Its tooltip is open, and would have taken the press.
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(asked()).not.toBeInTheDocument();
    expect(reset).not.toHaveBeenCalled();
  });

  it("keeps from the page itself, and from a field", async () => {
    const user = await ask();
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("{Escape}");
    expect(asked()).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ask" }));
    screen.getByRole("textbox").focus();
    await user.keyboard("{Escape}");
    expect(asked()).not.toBeInTheDocument();
  });

  it("leaves the press to a dialog opened over the question", async () => {
    const user = await ask();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    await user.keyboard("{Escape}");
    expect(asked()).toBeInTheDocument();
    dialog.remove();
  });
});

describe("the focus after the answer", () => {
  it.each(["Keep", "Reset"])("goes back to the key that asked, on %s", async (answer) => {
    const user = await ask();
    screen.getByRole("button", { name: answer }).focus();
    await user.keyboard("{Enter}");
    expect(reset).toHaveBeenCalledTimes(answer === "Reset" ? 1 : 0);
    expect(screen.getByRole("button", { name: "Ask" })).toHaveFocus();
  });

  it("stays where it went meanwhile", async () => {
    const user = await ask();
    screen.getByRole("textbox").focus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("textbox")).toHaveFocus();
  });
});
