import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ConfigResponse, HealthResponse, PluginInfo } from "./adapterClient";
import PluginIcon from "./PluginIcon";
import SinksTab from "./SinksTab";
import SourceTab from "./SourceTab";

const FIELD = { name: "url", label: "URL", type: "string" } as const;
const plugin = (type: string, name: string): PluginInfo => ({ type, name, configSchema: [FIELD] });

const health: HealthResponse = {
  source: { type: "static", healthy: true },
  sinks: [
    { type: "redis_streams", healthy: true },
    { type: "retired", healthy: false },
  ],
  availableSources: [plugin("static", "Static"), plugin("graphql", "GraphQL")],
  availableSinks: [plugin("redis_streams", "Redis Streams"), plugin("rabbitmq", "RabbitMQ")],
};
const config: ConfigResponse = {
  activeSource: "static",
  activeSinks: ["redis_streams"],
  sourceConfig: {},
  sinkConfig: {},
  status: health,
};

// Radix Select asks for these, and jsdom has none of them.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe("names of sources and sinks", () => {
  it("shows the active sinks by name, and by type when the adapter does not list one", async () => {
    const onRemove = vi.fn();
    render(
      <SinksTab
        health={health}
        config={config}
        loading={false}
        onAdd={vi.fn()}
        onRemove={onRemove}
      />
    );
    expect(screen.getByText("Redis Streams")).toBeInTheDocument();
    expect(screen.queryByText("redis_streams")).not.toBeInTheDocument();
    expect(screen.getByText("retired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Redis Streams" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Remove Redis Streams" }));
    expect(onRemove).toHaveBeenCalledWith("redis_streams");
  });

  it("offers sinks by name and adds them by type", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    render(
      <SinksTab health={health} config={config} loading={false} onAdd={onAdd} onRemove={vi.fn()} />
    );
    await user.click(screen.getByRole("button", { name: "Add sink" }));
    await user.click(screen.getByRole("combobox", { name: "Sink type" }));
    await user.click(await screen.findByRole("option", { name: "RabbitMQ" }));
    expect(screen.getByRole("combobox", { name: "Sink type" })).toHaveTextContent(/^RabbitMQ$/);

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledWith("rabbitmq", { url: "" });
  });

  it("keeps the form and its values when the adapter refuses them", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn().mockResolvedValueOnce("refused").mockResolvedValueOnce(undefined);
    render(
      <SinksTab health={health} config={config} loading={false} onAdd={onAdd} onRemove={vi.fn()} />
    );
    await user.click(screen.getByRole("button", { name: "Edit Redis Streams" }));
    await user.type(screen.getByLabelText("URL"), "redis://a");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByLabelText("URL")).toHaveValue("redis://a");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByLabelText("URL")).not.toBeInTheDocument());
  });

  it("shows the sources by name and connects them by type", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    render(<SourceTab health={health} config={config} loading={false} onConnect={onConnect} />);
    const select = screen.getByRole("combobox", { name: "Source type" });
    expect(select).toHaveTextContent("Static");

    await user.click(select);
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("option", { name: "Static (active)" })).toBeInTheDocument();
    await user.click(within(list).getByRole("option", { name: "GraphQL" }));
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(onConnect).toHaveBeenCalledWith("graphql", { url: "" });
  });
});

describe("PluginIcon", () => {
  const icon = (type: string) => render(<PluginIcon type={type} />).container.querySelector("svg");

  it.each([
    "redis",
    "redis_streams",
    "rabbitmq",
    "nats",
    "postgres",
    "mysql",
    "mqtt",
    "redpanda",
    "graphql",
    "rest",
    "webhook",
    "console",
    "static",
  ])("has one for %s, hidden from screen readers", (type) => {
    expect(icon(type)).toHaveAttribute("data-plugin-icon", type);
    expect(icon(type)).toHaveAttribute("aria-hidden", "true");
  });

  it("falls back to a plain one", () => {
    expect(icon("something_new")).toHaveAttribute("data-plugin-icon", "unknown");
  });
});
