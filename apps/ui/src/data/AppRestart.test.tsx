import { describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppRestartProvider, useAppRestart } from "./AppRestart";

describe("AppRestartProvider", () => {
  it("gives every mount-time fetch below it another go", async () => {
    const fetchOnce = vi.fn();
    function Child() {
      const restart = useAppRestart();
      useEffect(() => fetchOnce(), []);
      return (
        <button type="button" onClick={restart}>
          restart
        </button>
      );
    }
    render(
      <AppRestartProvider>
        <Child />
      </AppRestartProvider>
    );
    expect(fetchOnce).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button"));
    expect(fetchOnce).toHaveBeenCalledTimes(2);
  });
});
