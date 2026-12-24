import { act, screen } from "@testing-library/react";

/** What a key's tooltip says. Focus opens it at once; the pointer has a delay. */
export async function tipOf(key: HTMLElement): Promise<string | null> {
  act(() => key.blur());
  act(() => key.focus());
  const tip = await screen.findByRole("tooltip");
  const text = tip.textContent;
  act(() => key.blur());
  return text;
}
