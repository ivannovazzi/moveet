import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/utils/client", async () => {
  const { createMockClient } = await import("@/test/mocks/client");
  return {
    default: { ...createMockClient(), getClock: vi.fn().mockResolvedValue({ data: undefined }) },
  };
});

const broken = vi.hoisted(() => ({ current: true }));
vi.mock("@/Dock/MonitorPanel", () => ({
  default: ({ tab }: { tab: string }) => {
    if (broken.current && tab === "incidents") throw new Error("incident without a position");
    return <div>monitor shows {tab}</div>;
  },
}));

// Imported after the mocks so the hoisted factories are in place.
import { renderDockShell } from "@/test/dockProps";

const key = (name: string) => screen.getByRole("button", { name });

describe("a panel that throws", () => {
  beforeEach(() => {
    broken.current = true;
    window.localStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("keeps the console around it, and names what broke", async () => {
    renderDockShell();
    await userEvent.click(key("Monitor"));

    const panel = screen.getByRole("region", { name: "Monitor" });
    expect(within(panel).getByRole("alert")).toHaveTextContent("Incidents failed to load");
    expect(within(panel).getByRole("alert")).toHaveTextContent("incident without a position");
    expect(within(panel).getAllByRole("tab")).toHaveLength(7);
  });

  it("leaves the section's other views working", async () => {
    renderDockShell();
    await userEvent.click(key("Monitor"));
    await userEvent.click(screen.getByRole("tab", { name: "Events" }));

    expect(screen.getByText("monitor shows events")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("comes back with Retry", async () => {
    renderDockShell();
    await userEvent.click(key("Monitor"));
    broken.current = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(screen.getByText("monitor shows incidents")).toBeInTheDocument();
  });

  it("closes with Close, and every other section still opens", async () => {
    renderDockShell();
    await userEvent.click(key("Monitor"));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(key("Monitor")).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(key("Settings"));
    expect(screen.getByRole("region", { name: "Settings" })).toBeInTheDocument();
  });
});
