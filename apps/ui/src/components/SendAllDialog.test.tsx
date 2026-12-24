import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SendAllDialog from "./SendAllDialog";

function setup(props: Partial<React.ComponentProps<typeof SendAllDialog>> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(
    <SendAllDialog count={20} sending={false} onConfirm={onConfirm} onClose={onClose} {...props} />
  );
  return { onConfirm, onClose };
}

describe("SendAllDialog", () => {
  it("renders nothing while there is nothing to confirm", () => {
    setup({ count: null });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says how many vehicles move and that it cannot be undone", () => {
    setup({ count: 1200 });
    expect(screen.getByRole("dialog", { name: "Send all 1,200 vehicles here?" })).toHaveTextContent(
      "cannot be undone"
    );
  });

  it("confirms and cancels", async () => {
    const user = userEvent.setup();
    const { onConfirm, onClose } = setup();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Send 20 vehicles" }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("cannot be confirmed twice while sending", () => {
    setup({ sending: true });
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
  });
});
