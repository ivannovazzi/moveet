import { beforeEach, describe, expect, it } from "vitest";
import {
  addItem,
  discardDraft,
  draftSaved,
  getDraftState,
  hideDraft,
  isDirty,
  openDraft,
  removeItem,
  setAt,
  showDraft,
} from "./draftStore";

const event = (at: number) => ({ at, action: { type: "clear_incidents" } });

describe("scenario draft", () => {
  beforeEach(() => {
    discardDraft();
    openDraft({ name: "n", duration: 60, events: [event(1), event(2)] }, "n.json");
  });

  it("is dirty from the first change until it is saved or changed back", () => {
    const draft = () => getDraftState().draft!;
    expect(isDirty(draft())).toBe(false);
    setAt(["name"], "m");
    expect(isDirty(draft())).toBe(true);
    setAt(["name"], "n");
    expect(isDirty(draft())).toBe(false);
    setAt(["name"], "m");
    draftSaved("m.json", draft().doc);
    expect(isDirty(draft())).toBe(false);
    expect(draft().fileName).toBe("m.json");
  });

  it("keeps a hidden draft", () => {
    setAt(["name"], "m");
    hideDraft();
    expect(getDraftState()).toMatchObject({ open: false, draft: { doc: { name: "m" } } });
    showDraft();
    expect(getDraftState().open).toBe(true);
  });

  it("opens the item it adds, in a list the file did not have", () => {
    addItem("assertions", { type: "job_failures" });
    expect(getDraftState().draft!.doc.assertions).toHaveLength(1);
    expect(getDraftState().selected).toEqual({ list: "assertions", index: 0 });
  });

  it("closes the form of an item it removes", () => {
    addItem("events", event(3));
    removeItem("events", 0);
    expect(getDraftState().draft!.doc.events.map((e) => e.at)).toEqual([2, 3]);
    expect(getDraftState().selected).toBeNull();
  });

  it("ignores changes with no draft open", () => {
    discardDraft();
    setAt(["name"], "x");
    showDraft();
    expect(getDraftState()).toMatchObject({ draft: null, open: false });
  });
});
