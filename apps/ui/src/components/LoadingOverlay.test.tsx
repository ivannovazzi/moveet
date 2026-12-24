import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { config } from "@/utils/config";
import LoadingOverlay from "./LoadingOverlay";

describe("LoadingOverlay", () => {
  it("is hidden when visible is false", () => {
    render(<LoadingOverlay visible={false} />);
    const overlay = screen.getByRole("status", { hidden: true });
    expect(overlay).toHaveAttribute("aria-hidden", "true");
  });

  it("renders overlay when visible is true", () => {
    render(<LoadingOverlay visible={true} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it('has role="status" and aria-label', () => {
    render(<LoadingOverlay visible={true} />);
    const overlay = screen.getByRole("status");
    expect(overlay).toHaveAttribute("aria-label", "Loading map data");
  });

  it("shows label text", () => {
    render(<LoadingOverlay visible={true} />);
    expect(screen.getByText("Loading\u2026")).toBeInTheDocument();
  });

  it("names the address, how to start the simulator, and offers Retry", async () => {
    const onRetry = vi.fn();
    render(<LoadingOverlay visible problem="unreachable" onRetry={onRetry} />);
    const overlay = screen.getByRole("status");
    expect(overlay).toHaveTextContent(config.apiUrl);
    expect(overlay).toHaveTextContent("npm run dev:sim");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("points a refused origin at CORS_ORIGINS, with the origin to add", () => {
    render(<LoadingOverlay visible problem="blocked" />);
    expect(screen.getByRole("status")).toHaveTextContent("CORS_ORIGINS");
    expect(screen.getByRole("status")).toHaveTextContent(window.location.origin);
  });

  it("points a refused token at VITE_API_TOKEN", () => {
    render(<LoadingOverlay visible problem="unauthorized" />);
    expect(screen.getByRole("status")).toHaveTextContent("VITE_API_TOKEN");
  });

  it("does not call a slow map a failure", () => {
    render(<LoadingOverlay visible problem="slow" onRetry={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Still loading the map");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
