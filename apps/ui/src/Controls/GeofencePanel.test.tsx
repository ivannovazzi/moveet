import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { controlsRef, setMapControlsRef } from "@/components/Map/providers/controls";
import GeofencePanel from "./GeofencePanel";

const fence = (overrides: Partial<GeoFence> = {}): GeoFence => ({
  id: "f1",
  name: "Depot",
  type: "monitoring",
  polygon: [
    [36.8, -1.3],
    [36.9, -1.3],
    [36.9, -1.2],
  ],
  active: true,
  ...overrides,
});

const alert = (n: number, event: "enter" | "exit" = "enter"): GeoFenceEvent => ({
  type: "geofence:event",
  fenceId: "f1",
  fenceName: "Depot",
  vehicleId: `v${n}`,
  vehicleName: `Van ${n}`,
  event,
  timestamp: "2024-01-01T07:00:00.000Z",
});

function renderPanel(fences: GeoFence[], alerts: GeoFenceEvent[] = []) {
  render(
    <GeofencePanel
      fences={fences}
      alerts={alerts}
      onFenceToggle={vi.fn()}
      onFenceDelete={vi.fn()}
      drawingActive={false}
      vertexCount={0}
      onStartDrawing={vi.fn()}
      onCancelDrawing={vi.fn()}
      onConfirmDrawing={vi.fn()}
    />
  );
}

describe("GeofencePanel", () => {
  it("says who crossed which zone, and which way", () => {
    renderPanel([fence()], [alert(1), alert(2, "exit")]);
    expect(screen.getByText("Van 1 entered Depot")).toBeInTheDocument();
    expect(screen.getByText("Van 2 left Depot")).toBeInTheDocument();
  });

  it("shows the last five alerts, and all of them on request", async () => {
    renderPanel(
      [fence()],
      Array.from({ length: 8 }, (_, i) => alert(i))
    );
    expect(screen.getAllByText(/entered Depot/)).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getAllByText(/entered Depot/)).toHaveLength(8);
  });

  it("says that it keeps the latest 200 alerts only", async () => {
    renderPanel(
      [fence()],
      Array.from({ length: 200 }, (_, i) => alert(i))
    );
    expect(screen.getByText(", last 5 of the latest 200")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 200" }));
    expect(screen.getByText("Only the latest 200 are kept.")).toBeInTheDocument();
  });

  it("gives a zone the colour it has on the map", () => {
    renderPanel([
      fence(),
      fence({ id: "f2", name: "Yard", type: "restricted" }),
      fence({ id: "f3", name: "Own", color: "#aa00ff" }),
    ]);
    const swatch = (id: string) => screen.getByTestId(`swatch-${id}`).style.backgroundColor;
    expect(swatch("f1")).toBe("var(--color-status-ok)");
    expect(swatch("f2")).toBe("var(--color-status-error)");
    expect(swatch("f3")).toBe("rgb(170, 0, 255)");
  });

  it("shows a zone on the map when its row is clicked", async () => {
    const original = controlsRef;
    const setBounds = vi.fn();
    setMapControlsRef({ ...original, setBounds });
    renderPanel([fence()]);
    await userEvent.click(screen.getByRole("button", { name: "Show Depot on the map" }));
    expect(setBounds).toHaveBeenCalledWith([
      [36.8, -1.3],
      [36.9, -1.2],
    ]);
    setMapControlsRef(original);
  });
});
