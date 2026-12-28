import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConfigField } from "./adapterClient";
import ConfigForm from "./ConfigForm";

const FIELDS: ConfigField[] = [
  {
    name: "url",
    label: "Broker URL",
    type: "string",
    required: true,
    placeholder: "amqp://localhost:5672/vhost",
  },
  { name: "exchange", label: "Exchange", type: "string", default: "moveet" },
  { name: "tlsCa", label: "TLS CA", type: "string", advanced: "tls" },
  {
    name: "heartbeatSeconds",
    label: "Heartbeat (s)",
    type: "number",
    default: 30,
    advanced: "connection",
  },
  { name: "payloadTemplate", label: "Payload Template", type: "json", advanced: "payload" },
];

function setup(props: Partial<React.ComponentProps<typeof ConfigForm>> = {}) {
  const onSubmit = vi.fn();
  render(<ConfigForm fields={FIELDS} submitLabel="Add" onSubmit={onSubmit} {...props} />);
  return { onSubmit, user: userEvent.setup() };
}

const toggle = () => screen.getByRole("button", { name: /^Advanced/ });
const submit = () => screen.getByRole("button", { name: "Add" });

describe("ConfigForm", () => {
  it("keeps the advanced fields in a closed section", async () => {
    const { user } = setup();
    expect(screen.getByLabelText("Broker URL")).toBeVisible();
    expect(screen.getByLabelText("Exchange")).toBeVisible();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("TLS CA")).not.toBeVisible();

    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("TLS CA")).toBeVisible();
    const headings = screen.getAllByRole("group").map((group) => group.querySelector("legend"));
    expect(headings.map((legend) => legend?.textContent)).toEqual(["Connection", "Payload", "TLS"]);
  });

  it("shows every field of a schema without markers, and no section", () => {
    setup({ fields: FIELDS.map(({ advanced: _, ...field }) => field) });
    expect(screen.queryByRole("button", { name: /Advanced/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("TLS CA")).toBeVisible();
  });

  it("never hides a required field, or one under a heading it does not know", () => {
    setup({
      fields: [
        { name: "token", label: "Token", type: "string", required: true, advanced: "tls" },
        { name: "odd", label: "Odd", type: "string", advanced: "new" as "tls" },
      ],
    });
    expect(screen.getByLabelText("Token")).toBeVisible();
    expect(screen.getByLabelText("Odd")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Advanced/ })).not.toBeInTheDocument();
  });

  it("submits the fields of the closed section too", async () => {
    const { onSubmit, user } = setup();
    await user.type(screen.getByLabelText("Broker URL"), "amqp://broker");
    await user.click(submit());
    expect(onSubmit).toHaveBeenCalledWith({
      url: "amqp://broker",
      exchange: "moveet",
      tlsCa: "",
      heartbeatSeconds: 30,
    });
  });

  it("opens the section when one of its fields differs from its default", () => {
    setup({ initial: { url: "amqp://broker", heartbeatSeconds: 10, tlsCa: "" } });
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveTextContent("1 changed");
  });

  it("leaves it closed for defaults, also as text from the environment", () => {
    setup({ initial: { url: "amqp://broker", exchange: "other", heartbeatSeconds: "30" } });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).not.toHaveTextContent("changed");
  });

  it("opens the section for invalid JSON in it, and goes to the field", async () => {
    const { onSubmit, user } = setup();
    await user.type(screen.getByLabelText("Broker URL"), "amqp://broker");
    await user.click(toggle());
    await user.type(screen.getByLabelText("Payload Template"), "oops");
    await user.click(toggle());
    await user.click(submit());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent('"Payload Template" contains invalid JSON');
    expect(screen.getByLabelText("Payload Template")).toBeVisible();
    expect(screen.getByLabelText("Payload Template")).toHaveFocus();
  });

  it("opens the section when the browser refuses a value in it", () => {
    setup();
    fireEvent.invalid(screen.getByLabelText("Heartbeat (s)"));
    expect(screen.getByLabelText("Heartbeat (s)")).toBeVisible();
  });

  it("opens the section when the adapter refuses one of its fields", async () => {
    const onSubmit = vi.fn().mockResolvedValue("RabbitMQ sink: tlsCa cannot be read");
    const { user } = setup({ initial: { url: "amqp://broker" }, onSubmit });
    await user.click(submit());
    expect(await screen.findByLabelText("TLS CA")).toBeVisible();
  });

  it("stays closed when the adapter refuses something else", async () => {
    const onSubmit = vi.fn().mockResolvedValue("RabbitMQ sink: url is not a valid URL");
    const { user } = setup({ initial: { url: "amqp://broker" }, onSubmit });
    await user.click(submit());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("does not repeat a placeholder that the field already shows", () => {
    setup();
    expect(screen.getByPlaceholderText("amqp://localhost:5672/vhost")).toBeInTheDocument();
    expect(screen.queryByText("amqp://localhost:5672/vhost")).not.toBeInTheDocument();
  });

  it("keeps the line for a field that starts filled in", () => {
    setup({
      fields: [
        { name: "key", label: "Key", type: "string", default: "a.b", placeholder: "fleet.{id}" },
      ],
    });
    expect(screen.getByText("fleet.{id}")).toBeInTheDocument();
  });
});
